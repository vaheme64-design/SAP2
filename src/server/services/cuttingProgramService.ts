import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';

// Optional test-only Prisma override
let testPrismaOverride: any = null;
export function __setCuttingProgramPrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDbClient(): any | null {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) return null;
  return getPrismaClient();
}

function encodeJsonNotes(meta: Record<string, any>, notes?: string | null): string {
  const clean = notes ? String(notes).trim() : '';
  return `__META__:${JSON.stringify(meta)}${clean ? `\n${clean}` : ''}`;
}

function decodeJsonNotes(raw?: string | null): { meta: Record<string, any>; notes?: string } {
  if (!raw) return { meta: {}, notes: undefined };
  if (raw.startsWith('__META__:')) {
    const idx = raw.indexOf('\n');
    const jsonStr = idx >= 0 ? raw.slice(9, idx) : raw.slice(9);
    const rest = idx >= 0 ? raw.slice(idx + 1).trim() : '';
    try {
      const parsed = JSON.parse(jsonStr);
      return { meta: parsed && typeof parsed === 'object' ? parsed : {}, notes: rest || undefined };
    } catch {
      return { meta: {}, notes: raw };
    }
  }
  return { meta: {}, notes: raw };
}

function mapDbRowToProgramRow(row: any, idx: number): any {
  const { meta } = decodeJsonNotes(row.notes);
  return {
    id: row.id,
    rowNo: Number(row.rowOrder || idx + 1),
    coilId: meta.coilId || null,
    coilCode: meta.coilCode || null,
    thicknessMm: Number(row.sheetThicknessMm || 0),
    coilWidthMm: Number(row.stripWidthMm || 0),
    coilPackSerial: row.allocatedCoilPackNumber || '',
    materialGrade: row.materialGrade || '',
    rawMaterialCode: row.allocatedCoilPartNumber || '',
    rawMaterialPartId: meta.rawMaterialPartId || null,
    coilRemainingWeightBeforeKg: meta.coilRemainingWeightBeforeKg ?? null,
    coilRemainingWeightAfterKg: meta.coilRemainingWeightAfterKg ?? null,
    partId: row.partId || meta.partId || '',
    partCode: row.partNumber,
    partName: row.partName,
    partAlias: meta.partAlias || undefined,
    cutDimensionMm: Number(row.stripLengthMm || 0),
    sideCutMm: meta.sideCutMm ?? null,
    sheetCount: Math.round(Number(row.plannedQty || 0)),
    cutWeightKg: Number(row.requiredWeightKg || 0),
    piecesPerStrip: row.piecesPerStrip != null ? Number(row.piecesPerStrip) : null,
    estimatedPartsQty: meta.estimatedPartsQty ?? null,
    qcStatus: meta.qcStatus || 'PENDING',
    actualCutSheets: row.actualCutQty != null && Number(row.actualCutQty) > 0 ? Math.round(Number(row.actualCutQty)) : meta.actualCutSheets ?? null,
    manufacturingOrderId: meta.manufacturingOrderId || null,
    manufacturingOrderNumber: row.moNumber || null,
    manufacturingOrderStatus: meta.manufacturingOrderStatus || null,
    routingStepNumber: meta.routingStepNumber ?? null,
    routingStepCode: meta.routingStepCode || null,
    routingStepName: meta.routingStepName || null,
    cuttingRole: meta.cuttingRole || 'PRIMARY_MATERIAL_CUT',
    consumesRawMaterial: meta.consumesRawMaterial ?? true,
    materialAlreadyIssuedOnMo: Boolean(meta.materialAlreadyIssuedOnMo),
    warehouseIssueDocId: meta.warehouseIssueDocId || null,
    warehouseIssueDocNumber: meta.warehouseIssueDocNumber || null,
    warehouseIssuedWeightKg: meta.warehouseIssuedWeightKg ?? null,
    warehouseIssuedAt: meta.warehouseIssuedAt || null,
  };
}

function mapDbProgramToDocument(prog: any): any {
  const { meta, notes } = decodeJsonNotes(prog.notes);
  const rows = Array.isArray(prog.rows)
    ? [...prog.rows]
        .sort((a: any, b: any) => Number(a.rowOrder || 0) - Number(b.rowOrder || 0))
        .map((r: any, idx: number) => mapDbRowToProgramRow(r, idx))
    : [];
  const totalWeightKg =
    meta.totalWeightKg != null
      ? Number(meta.totalWeightKg)
      : Math.round(rows.reduce((s: number, r: any) => s + (r.consumesRawMaterial !== false ? Number(r.cutWeightKg || 0) : 0), 0) * 100) / 100;

  return {
    id: prog.id,
    cuttingNumber: prog.programNumber,
    issueDateJalali: prog.planDateJalali,
    issuerName: prog.createdBy,
    approverName: meta.approverName || '',
    warehouseRecipient: prog.warehouseCode || meta.warehouseRecipient || '',
    operatorName: prog.operatorName || '',
    machineName: prog.machineName || '',
    shiftName: prog.shiftName || 'صبح',
    status: prog.status || 'DRAFT',
    notes: notes || '',
    rows,
    totalWeightKg,
    createdAt: prog.createdAt ? new Date(prog.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: prog.updatedAt ? new Date(prog.updatedAt).toISOString() : new Date().toISOString(),
  };
}

function mapDbSpecToDto(row: any): any {
  const { meta } = decodeJsonNotes(row.notes);
  return {
    id: row.id,
    partId: row.partId || meta.partId || row.partNumber,
    partCode: row.partNumber,
    partName: row.partName,
    defaultCutDimensionMm: Number(row.stripLengthMm || 0),
    defaultSideCutMm: meta.defaultSideCutMm ?? null,
    piecesPerStrip: row.piecesPerStrip != null ? Number(row.piecesPerStrip) : null,
    defaultRawMaterialCode: row.defaultCoilPartNumber || null,
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

export async function listCuttingProgramsFromDb(): Promise<any[] | null> {
  const prisma = getDbClient();
  if (!prisma?.cuttingProgram) return null;
  const rows = await prisma.cuttingProgram.findMany({
    include: { rows: { orderBy: { rowOrder: 'asc' } } },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(mapDbProgramToDocument);
}

export async function upsertCuttingProgramInDb(doc: any): Promise<any | null> {
  const prisma = getDbClient();
  if (!prisma?.cuttingProgram) return null;

  const runTx = async (tx: any) => {
    const existing = await tx.cuttingProgram.findFirst({
      where: {
        OR: [
          ...(doc.id ? [{ id: doc.id }] : []),
          ...(doc.cuttingNumber ? [{ programNumber: String(doc.cuttingNumber) }] : []),
        ],
      },
      select: { id: true },
    });

    const headerMeta = {
      approverName: doc.approverName || '',
      warehouseRecipient: doc.warehouseRecipient || '',
      totalWeightKg: Number(doc.totalWeightKg || 0),
    };

    const rowInputs = Array.isArray(doc.rows) ? doc.rows : [];
    const partLookupIds = new Set<string>();
    if (tx.part?.findMany && rowInputs.length > 0) {
      const candidates = rowInputs.map((r: any) => r.partId).filter(Boolean);
      if (candidates.length > 0) {
        const foundParts = await tx.part.findMany({
          where: { id: { in: candidates } },
          select: { id: true },
        });
        foundParts.forEach((p: any) => partLookupIds.add(p.id));
      }
    }

    const mappedRowsData = rowInputs.map((r: any, idx: number) => ({
      rowOrder: Number(r.rowNo || idx + 1),
      partId: r.partId && partLookupIds.has(r.partId) ? r.partId : null,
      partNumber: String(r.partCode || r.partId || `PART-${idx + 1}`),
      partName: String(r.partName || ''),
      plannedQty: Number(r.sheetCount || 0),
      actualCutQty: Number(r.actualCutSheets || 0),
      materialGrade: r.materialGrade || null,
      sheetThicknessMm: Number(r.thicknessMm || 0),
      stripWidthMm: Number(r.coilWidthMm || 0),
      stripLengthMm: Number(r.cutDimensionMm || 0),
      piecesPerStrip: Math.max(1, Math.round(Number(r.piecesPerStrip || 1))),
      requiredWeightKg: Number(r.cutWeightKg || 0),
      allocatedCoilPackNumber: r.coilPackSerial || null,
      allocatedCoilPartNumber: r.rawMaterialCode || null,
      allocatedCoilWeightKg:
        r.coilRemainingWeightBeforeKg != null ? Number(r.coilRemainingWeightBeforeKg) : null,
      moNumber: r.manufacturingOrderNumber || null,
      notes: encodeJsonNotes({
        partId: r.partId || '',
        partAlias: r.partAlias || null,
        coilId: r.coilId || null,
        coilCode: r.coilCode || null,
        rawMaterialPartId: r.rawMaterialPartId || null,
        coilRemainingWeightBeforeKg: r.coilRemainingWeightBeforeKg ?? null,
        coilRemainingWeightAfterKg: r.coilRemainingWeightAfterKg ?? null,
        sideCutMm: r.sideCutMm ?? null,
        estimatedPartsQty: r.estimatedPartsQty ?? null,
        qcStatus: r.qcStatus || 'PENDING',
        actualCutSheets: r.actualCutSheets ?? null,
        manufacturingOrderId: r.manufacturingOrderId || null,
        manufacturingOrderStatus: r.manufacturingOrderStatus || null,
        routingStepNumber: r.routingStepNumber ?? null,
        routingStepCode: r.routingStepCode || null,
        routingStepName: r.routingStepName || null,
        cuttingRole: r.cuttingRole || 'PRIMARY_MATERIAL_CUT',
        consumesRawMaterial: r.consumesRawMaterial ?? true,
        materialAlreadyIssuedOnMo: Boolean(r.materialAlreadyIssuedOnMo),
        warehouseIssueDocId: r.warehouseIssueDocId || null,
        warehouseIssueDocNumber: r.warehouseIssueDocNumber || null,
        warehouseIssuedWeightKg: r.warehouseIssuedWeightKg ?? null,
        warehouseIssuedAt: r.warehouseIssuedAt || null,
      }),
    }));

    if (existing) {
      if (tx.cuttingProgramRow?.deleteMany) {
        await tx.cuttingProgramRow.deleteMany({ where: { programId: existing.id } });
      }
      const updated = await tx.cuttingProgram.update({
        where: { id: existing.id },
        data: {
          title: `برنامه برشکاری شماره ${doc.cuttingNumber}`,
          status: String(doc.status || 'DRAFT'),
          planDateJalali: String(doc.issueDateJalali || ''),
          shiftName: String(doc.shiftName || 'صبح'),
          operatorName: doc.operatorName || null,
          machineName: doc.machineName || null,
          warehouseCode: doc.warehouseRecipient || null,
          notes: encodeJsonNotes(headerMeta, doc.notes),
          rows: { create: mappedRowsData },
        },
        include: { rows: { orderBy: { rowOrder: 'asc' } } },
      });
      return mapDbProgramToDocument(updated);
    }

    const created = await tx.cuttingProgram.create({
      data: {
        programNumber: String(doc.cuttingNumber),
        title: `برنامه برشکاری شماره ${doc.cuttingNumber}`,
        status: String(doc.status || 'DRAFT'),
        planDateJalali: String(doc.issueDateJalali || ''),
        shiftName: String(doc.shiftName || 'صبح'),
        operatorName: doc.operatorName || null,
        machineName: doc.machineName || null,
        warehouseCode: doc.warehouseRecipient || null,
        notes: encodeJsonNotes(headerMeta, doc.notes),
        createdBy: String(doc.issuerName || 'برنامه‌ریزی تولید'),
        rows: { create: mappedRowsData },
      },
      include: { rows: { orderBy: { rowOrder: 'asc' } } },
    });
    return mapDbProgramToDocument(created);
  };

  return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
}

export async function deleteCuttingProgramInDb(idOrNumber: string): Promise<boolean> {
  const prisma = getDbClient();
  if (!prisma?.cuttingProgram) return false;
  const existing = await prisma.cuttingProgram.findFirst({
    where: { OR: [{ id: idOrNumber }, { programNumber: idOrNumber }] },
    select: { id: true },
  });
  if (!existing) return false;
  await prisma.cuttingProgram.delete({ where: { id: existing.id } });
  return true;
}

export async function listPartCuttingSpecsFromDb(): Promise<Record<string, any> | null> {
  const prisma = getDbClient();
  if (!prisma?.partCuttingSpec) return null;
  const rows = await prisma.partCuttingSpec.findMany({
    orderBy: { partNumber: 'asc' },
  });
  const map: Record<string, any> = {};
  for (const row of rows) {
    const dto = mapDbSpecToDto(row);
    map[dto.partId] = dto;
  }
  return map;
}

export async function upsertPartCuttingSpecInDb(spec: {
  partId: string;
  partCode: string;
  partName: string;
  defaultCutDimensionMm: number;
  defaultSideCutMm?: number | null;
  piecesPerStrip?: number | null;
  defaultRawMaterialCode?: string | null;
}): Promise<any | null> {
  const prisma = getDbClient();
  if (!prisma?.partCuttingSpec) return null;

  const partExists = prisma.part?.findUnique
    ? await prisma.part.findUnique({ where: { id: spec.partId }, select: { id: true } })
    : null;

  const partNumber = String(spec.partCode || spec.partId).trim();
  const upserted = await prisma.partCuttingSpec.upsert({
    where: { partNumber },
    update: {
      partName: spec.partName || partNumber,
      stripLengthMm: Number(spec.defaultCutDimensionMm || 0),
      piecesPerStrip: Math.max(1, Math.round(Number(spec.piecesPerStrip || 1))),
      defaultCoilPartNumber: spec.defaultRawMaterialCode || null,
      notes: encodeJsonNotes({
        partId: spec.partId,
        defaultSideCutMm: spec.defaultSideCutMm ?? null,
      }),
    },
    create: {
      partId: partExists?.id || null,
      partNumber,
      partName: spec.partName || partNumber,
      stripLengthMm: Number(spec.defaultCutDimensionMm || 0),
      piecesPerStrip: Math.max(1, Math.round(Number(spec.piecesPerStrip || 1))),
      defaultCoilPartNumber: spec.defaultRawMaterialCode || null,
      notes: encodeJsonNotes({
        partId: spec.partId,
        defaultSideCutMm: spec.defaultSideCutMm ?? null,
      }),
    },
  });
  return mapDbSpecToDto(upserted);
}

export async function deletePartCuttingSpecInDb(partIdOrCode: string): Promise<boolean> {
  const prisma = getDbClient();
  if (!prisma?.partCuttingSpec) return false;
  const existing = await prisma.partCuttingSpec.findFirst({
    where: {
      OR: [
        { partId: partIdOrCode },
        { partNumber: partIdOrCode },
        { id: partIdOrCode },
      ],
    },
    select: { id: true },
  });
  if (!existing) return false;
  await prisma.partCuttingSpec.delete({ where: { id: existing.id } });
  return true;
}

