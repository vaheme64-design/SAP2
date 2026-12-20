import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';

export interface EntityRevisionDto {
  id: string;
  entityType: 'CUSTOMER_ORDER' | 'MATERIAL_CONTRACT';
  entityId: string;
  version: number;
  date: string;
  changedBy: string;
  summary: string;
  changes: Array<{ field: string; oldVal: string; newVal: string }>;
}

export interface ScheduleOverrideEntry {
  day: string;
  shift: string;
}

// Optional test-only Prisma override
let testPrismaOverride: any = null;
export function __setOperationalStatePrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDbClient(): any | null {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) return null;
  return getPrismaClient();
}

const memoryFallback = {
  revisions: [] as EntityRevisionDto[],
  scheduleOverrides: {} as Record<string, ScheduleOverrideEntry>,
  productStructures: [] as any[],
};

/* ---------------- ENTITY REVISIONS (CustomerOrder & MaterialContract) ---------------- */

export async function listEntityRevisions(
  entityType: 'CUSTOMER_ORDER' | 'MATERIAL_CONTRACT',
  entityId?: string,
): Promise<Record<string, EntityRevisionDto[]>> {
  const prisma = getDbClient();
  let list: EntityRevisionDto[];

  if (prisma?.entityRevisionLog) {
    const rows = await prisma.entityRevisionLog.findMany({
      where: {
        entityType,
        ...(entityId ? { entityId } : {}),
      },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
    });
    list = rows.map((r: any) => ({
      id: r.id,
      entityType: r.entityType,
      entityId: r.entityId,
      version: Number(r.version || 1),
      date: r.revisionDate,
      changedBy: r.changedBy,
      summary: r.summary,
      changes: Array.isArray(r.changesJson) ? r.changesJson : [],
    }));
  } else {
    list = memoryFallback.revisions.filter(
      r => r.entityType === entityType && (!entityId || r.entityId === entityId),
    );
  }

  const grouped: Record<string, EntityRevisionDto[]> = {};
  for (const rev of list) {
    if (!grouped[rev.entityId]) grouped[rev.entityId] = [];
    grouped[rev.entityId].push(rev);
  }
  return grouped;
}

export async function appendEntityRevision(input: {
  entityType: 'CUSTOMER_ORDER' | 'MATERIAL_CONTRACT';
  entityId: string;
  version?: number;
  date?: string;
  changedBy?: string;
  summary: string;
  changes?: Array<{ field: string; oldVal: string; newVal: string }>;
}): Promise<EntityRevisionDto> {
  const revDate = input.date || new Date().toISOString().slice(0, 10);
  const changedBy = input.changedBy?.trim() || 'کاربر سیستم';
  const changes = Array.isArray(input.changes) ? input.changes : [];

  const prisma = getDbClient();
  if (prisma?.entityRevisionLog) {
    const prevCount = await prisma.entityRevisionLog.count({
      where: { entityType: input.entityType, entityId: input.entityId },
    });
    const version = input.version || prevCount + 1;
    const created = await prisma.entityRevisionLog.create({
      data: {
        entityType: input.entityType,
        entityId: input.entityId,
        version,
        revisionDate: revDate,
        changedBy,
        summary: input.summary.trim() || 'بازنگری سند',
        changesJson: changes,
      },
    });
    return {
      id: created.id,
      entityType: input.entityType,
      entityId: created.entityId,
      version: created.version,
      date: created.revisionDate,
      changedBy: created.changedBy,
      summary: created.summary,
      changes: Array.isArray(created.changesJson) ? created.changesJson : [],
    };
  }

  const existingCount = memoryFallback.revisions.filter(
    r => r.entityType === input.entityType && r.entityId === input.entityId,
  ).length;
  const dto: EntityRevisionDto = {
    id: `REV-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    entityType: input.entityType,
    entityId: input.entityId,
    version: input.version || existingCount + 1,
    date: revDate,
    changedBy,
    summary: input.summary.trim() || 'بازنگری سند',
    changes,
  };
  memoryFallback.revisions.unshift(dto);
  return dto;
}

/* ---------------- PRODUCTION SCHEDULE OVERRIDES ---------------- */

export async function listScheduleOverrides(): Promise<Record<string, ScheduleOverrideEntry>> {
  const prisma = getDbClient();
  if (prisma?.operationScheduleOverride) {
    const rows = await prisma.operationScheduleOverride.findMany();
    const map: Record<string, ScheduleOverrideEntry> = {};
    for (const r of rows) {
      map[r.operationKey] = { day: r.overrideDay, shift: r.overrideShift };
    }
    return map;
  }
  return { ...memoryFallback.scheduleOverrides };
}

export async function upsertScheduleOverrides(
  overrides: Record<string, ScheduleOverrideEntry>,
  updatedBy?: string,
): Promise<Record<string, ScheduleOverrideEntry>> {
  const entries = Object.entries(overrides || {});
  const prisma = getDbClient();

  if (prisma?.operationScheduleOverride) {
    for (const [operationKey, val] of entries) {
      if (!val || !val.day || !val.shift) continue;
      const moNumber = operationKey.split('::')[0] || operationKey;
      await prisma.operationScheduleOverride.upsert({
        where: {
          moNumber_operationKey: { moNumber, operationKey },
        },
        update: {
          overrideDay: String(val.day),
          overrideShift: String(val.shift),
          updatedBy: updatedBy || null,
        },
        create: {
          moNumber,
          operationKey,
          overrideDay: String(val.day),
          overrideShift: String(val.shift),
          updatedBy: updatedBy || null,
        },
      });
    }
    return listScheduleOverrides();
  }

  for (const [key, val] of entries) {
    if (val && val.day && val.shift) {
      memoryFallback.scheduleOverrides[key] = { day: String(val.day), shift: String(val.shift) };
    }
  }
  return { ...memoryFallback.scheduleOverrides };
}

/* ---------------- PRODUCT STRUCTURES (PostgreSQL Table) ---------------- */

export async function listProductStructuresFromDb(): Promise<any[] | null> {
  const prisma = getDbClient();
  if (!prisma?.productStructureRecord) return null;
  const rows = await prisma.productStructureRecord.findMany({
    orderBy: { updatedAt: 'desc' },
  });
  return rows.map((r: any) => r.payloadJson);
}

export async function saveProductStructuresToDb(
  structures: any[],
  updatedBy?: string,
): Promise<any[]> {
  const prisma = getDbClient();
  if (!prisma?.productStructureRecord) {
    memoryFallback.productStructures = structures;
    return structures;
  }

  for (const item of structures) {
    if (!item || typeof item !== 'object') continue;
    const code = String(item.id || item.code || item.partCode || `BOM-${Date.now()}`).trim();
    const partNumber = String(item.partCode || item.partNumber || code).trim();
    const matchedPart = prisma.part?.findFirst
      ? await prisma.part.findFirst({
          where: { OR: [{ id: item.partId || '' }, { partNumber }] },
          select: { id: true },
        })
      : null;

    await prisma.productStructureRecord.upsert({
      where: { code },
      update: {
        partId: matchedPart?.id || null,
        partNumber,
        payloadJson: item,
        updatedBy: updatedBy || null,
      },
      create: {
        code,
        partId: matchedPart?.id || null,
        partNumber,
        payloadJson: item,
        updatedBy: updatedBy || null,
      },
    });
  }

  const saved = await listProductStructuresFromDb();
  return saved || structures;
}
