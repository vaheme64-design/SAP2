/**
 * KPIMS — Idempotent Snapshot-to-Relational Synchronization Service
 *
 * Bridges the gap between snapshot-based Cloud Sync (`inventory_app_state_snapshots`
 * and `wip_state_snapshots`) and PostgreSQL relational tables (`units_of_measure`,
 * `materials`, `warehouses`, `customers`, `shifts`, `operations`, `machines`,
 * `dies`, `part_routes`, `route_operations`, `boms`, `bom_items`,
 * `material_contracts`, `contract_commercial_lines`, plus transactional entities
 * via `runSnapshotToRelationalBackfill` when valid).
 *
 * Design rules:
 * - Strictly idempotent and non-destructive: never deletes existing operational rows.
 * - Tolerates legacy orphaned snapshot entries (e.g., old ECU dies/routings/BOMs
 *   whose parts were deleted from `parts`) by skipping only those orphaned records
 *   with an explicit warning instead of aborting valid user records.
 * - Uses Prisma ORM parameterized queries exclusively.
 */

import {
  ContractStatus,
  DieStatus,
  DieType,
  MachineStatus,
  MachineType,
  MOStatus,
  Prisma,
  ProductionOpStatus,
  TransferStatus,
  type PrismaClient,
} from '@prisma/client';
import {
  upsertBomInDb,
  upsertMasterOperationInDb,
  upsertRoutingInDb,
} from './engineeringMasterDataService';
import { runSnapshotToRelationalBackfill } from '../backfill/snapshotBackfillService';
import { ensureAdditivePostgresSchemaWithPrisma } from '../db/prisma';

export interface RelationalSyncSummary {
  unitsSynced: number;
  materialsSynced: number;
  warehousesSynced: number;
  customersSynced: number;
  shiftsSynced: number;
  operationsSynced: number;
  machinesSynced: number;
  diesSynced: number;
  routingsSynced: number;
  bomsSynced: number;
  contractsSynced: number;
  manufacturingOrdersSynced: number;
  productionTransfersSynced: number;
  backfillInserts: number;
  skippedOrphans: string[];
  warnings: string[];
}

function toDec(val: unknown, fallback = '0'): Prisma.Decimal {
  const n = Number(val);
  if (Number.isFinite(n)) return new Prisma.Decimal(n);
  return new Prisma.Decimal(fallback);
}

function parseDateSafe(raw: unknown, fallback: Date = new Date()): Date {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const d = new Date(raw.trim());
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

function mapMachineType(machine: Record<string, any>): MachineType {
  const explicit = String(machine.machineType || machine.type || '').trim().toUpperCase();
  if (Object.values(MachineType).includes(explicit as MachineType)) {
    return explicit as MachineType;
  }
  const code = String(machine.code || '').toUpperCase();
  const proc = String(machine.processType || '').toUpperCase();
  const name = String(machine.name || '');
  if (code.startsWith('BRK') || proc === 'BENDING') return MachineType.PRESS_BRAKE;
  if (code.startsWith('SHT') || code.startsWith('SLT') || proc === 'SHEARING') {
    return MachineType.SHEARING_MACHINE;
  }
  if (code.startsWith('WLD-SPT') || proc === 'SPOT_WELD') return MachineType.SPOT_WELDER;
  if (code.startsWith('WLD-ROB') || proc === 'CO2_WELD') return MachineType.CO2_WELDING_CELL;
  if (code.startsWith('PNT') || proc === 'PAINT') return MachineType.PAINT_LINE;
  if (code.startsWith('ASM') || proc === 'ASSEMBLY') return MachineType.ASSEMBLY_BENCH;
  if (name.includes('هیدرولیک') || proc === 'DRAWING') return MachineType.HYDRAULIC_PRESS;
  return MachineType.MECHANICAL_PRESS;
}

function mapMachineStatus(raw: unknown): MachineStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(MachineStatus).includes(s as MachineStatus)) return s as MachineStatus;
  return MachineStatus.ACTIVE;
}

function mapDieType(die: Record<string, any>): DieType {
  const explicit = String(die.dieType || die.type || '').trim().toUpperCase();
  if (Object.values(DieType).includes(explicit as DieType)) return explicit as DieType;
  const proc = String(die.processType || '').toUpperCase();
  const code = String(die.code || '').toUpperCase();
  if (proc === 'BLANKING' || code.includes('BLK')) return DieType.BLANKING_DIE;
  if (proc === 'DRAWING' || code.includes('DRW')) return DieType.DRAWING_DIE;
  if (proc === 'TRIMMING' || code.includes('TRM')) return DieType.TRIMMING_DIE;
  if (proc === 'PUNCH_FORM' || code.includes('PNC')) return DieType.PIERCING_DIE;
  return DieType.FORMING_DIE;
}

function mapDieStatus(raw: unknown): DieStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(DieStatus).includes(s as DieStatus)) return s as DieStatus;
  return DieStatus.READY;
}

function mapContractStatus(raw: unknown): ContractStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(ContractStatus).includes(s as ContractStatus)) return s as ContractStatus;
  if (s === 'SUSPENDED') return ContractStatus.DRAFT;
  if (s === 'CLOSED' || s === 'COMPLETED') return ContractStatus.FULFILLED;
  if (s === 'CANCELLED') return ContractStatus.TERMINATED;
  return ContractStatus.ACTIVE;
}

function mapMoStatus(raw: unknown): MOStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(MOStatus).includes(s as MOStatus)) return s as MOStatus;
  if (s === 'PAUSED' || s === 'ON_HOLD') return MOStatus.SUSPENDED;
  if (s === 'OPEN') return MOStatus.RELEASED;
  return MOStatus.RELEASED;
}

function mapProductionOpStatus(raw: unknown): ProductionOpStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(ProductionOpStatus).includes(s as ProductionOpStatus)) {
    return s as ProductionOpStatus;
  }
  if (s === 'WAITING' || s === 'WAITING_INPUT' || s === 'READY_FOR_TRANSFER') {
    return ProductionOpStatus.READY;
  }
  if (s === 'RUNNING' || s === 'ACTIVE' || s === 'PAUSED') {
    return ProductionOpStatus.IN_PROGRESS;
  }
  if (s === 'DONE' || s === 'FINISHED') {
    return ProductionOpStatus.COMPLETED;
  }
  return ProductionOpStatus.PENDING;
}

function mapTransferStatus(raw: unknown): TransferStatus {
  const s = String(raw || '').trim().toUpperCase();
  if (Object.values(TransferStatus).includes(s as TransferStatus)) return s as TransferStatus;
  if (s === 'PENDING_APPROVAL' || s === 'PENDING' || s === 'IN_TRANSIT') {
    return TransferStatus.DISPATCHED;
  }
  if (s === 'APPROVED' || s === 'COMPLETED') return TransferStatus.RECEIVED;
  return TransferStatus.DISPATCHED;
}

function inferWarehouseType(raw: unknown, code: string) {
  const s = String(raw || '').trim().toUpperCase();
  if (['RAW_MATERIALS', 'WIP', 'FINISHED_GOODS', 'SCRAP', 'TOOLING_DIES'].includes(s)) {
    return s as any;
  }
  const c = code.toUpperCase();
  if (c.includes('FIN')) return 'FINISHED_GOODS' as const;
  if (c.includes('SCRAP')) return 'SCRAP' as const;
  if (c.includes('DIE') || c.includes('TOOL')) return 'TOOLING_DIES' as const;
  if (c.includes('WIP')) return 'WIP' as const;
  return 'RAW_MATERIALS' as const;
}

function collectBomComponentCodes(components: any[]): Array<{ id?: string; code?: string }> {
  const refs: Array<{ id?: string; code?: string }> = [];
  const visit = (item: any) => {
    if (!item || typeof item !== 'object') return;
    refs.push({
      id: item.componentPartId ? String(item.componentPartId).trim() : undefined,
      code:
        item.componentPartCode || item.componentCode
          ? String(item.componentPartCode || item.componentCode).trim()
          : undefined,
    });
    const children = Array.isArray(item.children)
      ? item.children
      : Array.isArray(item.childComponents)
        ? item.childComponents
        : [];
    for (const child of children) visit(child);
  };
  for (const c of components) visit(c);
  return refs;
}

export interface RelationalSyncProgressUpdate {
  phase: string;
  label: string;
  detail?: string;
  fraction: number;
  completed?: number;
  total?: number;
}

export type RelationalSyncProgressCallback = (update: RelationalSyncProgressUpdate) => void;

/**
 * Synchronizes a snapshot bundle (`inventoryPayload` + `wipPayload`) into
 * PostgreSQL relational tables idempotently.
 */
export async function syncSnapshotBundleToRelationalPostgres(
  prisma: PrismaClient,
  inventoryPayload: Record<string, any>,
  wipPayload: Record<string, any> = {},
  onProgress?: RelationalSyncProgressCallback,
): Promise<RelationalSyncSummary> {
  const emitProgress = (
    phase: string,
    label: string,
    fraction: number,
    detail?: string,
    completed?: number,
    total?: number,
  ) => {
    try {
      onProgress?.({
        phase,
        label,
        fraction: Math.max(0, Math.min(1, fraction)),
        detail,
        completed,
        total,
      });
    } catch {
      // never fail sync due to progress callback
    }
  };
  const summary: RelationalSyncSummary = {
    unitsSynced: 0,
    materialsSynced: 0,
    warehousesSynced: 0,
    customersSynced: 0,
    shiftsSynced: 0,
    operationsSynced: 0,
    machinesSynced: 0,
    diesSynced: 0,
    routingsSynced: 0,
    bomsSynced: 0,
    contractsSynced: 0,
    manufacturingOrdersSynced: 0,
    productionTransfersSynced: 0,
    backfillInserts: 0,
    skippedOrphans: [],
    warnings: [],
  };

  if (!inventoryPayload || typeof inventoryPayload !== 'object') {
    emitProgress('done', 'پایان همگام‌سازی رابطه‌ای', 1);
    return summary;
  }

  // Ensure additive PostgreSQL columns (such as parts.targetWarehouseId) and tables exist on target DB
  await ensureAdditivePostgresSchemaWithPrisma(prisma);

  emitProgress('units', 'همگام‌سازی واحدهای اندازه‌گیری...', 0.03);
  // 1. Units of Measure
  const units: any[] = Array.isArray(inventoryPayload.units) ? inventoryPayload.units : [];
  for (const u of units) {
    const code = String(u.symbol || u.code || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.unitOfMeasure.findFirst({ where: { code } });
      const unitData = {
        name: String(u.title || u.name || code),
        symbol: code.toLowerCase(),
        isBase: Boolean(u.isBaseUnit ?? u.isBase),
        active: u.active !== undefined ? Boolean(u.active) : true,
      };
      if (!existing) {
        await prisma.unitOfMeasure.create({
          data: {
            id: u.id ? String(u.id) : `UNIT-${code}`,
            code,
            ...unitData,
          },
        });
      } else {
        await prisma.unitOfMeasure.update({
          where: { id: existing.id },
          data: unitData,
        });
      }
      summary.unitsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Unit ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitProgress('materials', 'همگام‌سازی گریدهای متریال...', 0.08);
  // 2. Materials (from materialGrades + any grade referenced by contracts)
  const materialGrades: any[] = Array.isArray(inventoryPayload.materialGrades)
    ? inventoryPayload.materialGrades
    : [];
  const contracts: any[] = Array.isArray(inventoryPayload.contracts) ? inventoryPayload.contracts : [];
  const gradesToEnsure = new Map<string, any>();
  for (const m of materialGrades) {
    const grade = String(m.code || m.grade || '').trim();
    if (grade) gradesToEnsure.set(grade.toUpperCase(), m);
  }
  for (const c of contracts) {
    const grade = String(c.materialGrade || '').trim();
    if (grade && !gradesToEnsure.has(grade.toUpperCase())) {
      gradesToEnsure.set(grade.toUpperCase(), {
        code: grade,
        name: `ورق فولادی گرید ${grade}`,
        densityKgM3: 7850,
      });
    }
  }

  const materialByGradeUpper = new Map<string, any>();
  const existingMaterials = await prisma.material.findMany();
  for (const m of existingMaterials) {
    materialByGradeUpper.set(m.grade.trim().toUpperCase(), m);
    materialByGradeUpper.set(m.code.trim().toUpperCase(), m);
  }

  for (const [gradeUpper, m] of gradesToEnsure.entries()) {
    const grade = String(m.code || m.grade || gradeUpper).trim();
    const code = gradeUpper.startsWith('MAT-') ? gradeUpper : `MAT-${gradeUpper}`;
    const existingMat = materialByGradeUpper.get(gradeUpper) || materialByGradeUpper.get(code);
    try {
      if (!existingMat) {
        const created = await prisma.material.create({
          data: {
            code,
            name: String(m.name || `ورق فولادی گرید ${grade}`),
            grade,
            standard: m.standard ? String(m.standard) : null,
            densityKgM3: toDec(m.densityKgM3 ?? 7850, '7850'),
            yieldStrengthMpa:
              m.yieldStrengthMpa !== undefined && m.yieldStrengthMpa !== null
                ? toDec(m.yieldStrengthMpa)
                : null,
            tensileStrengthMpa:
              m.tensileStrengthMpa !== undefined && m.tensileStrengthMpa !== null
                ? toDec(m.tensileStrengthMpa)
                : null,
            active: m.active !== undefined ? Boolean(m.active) : true,
          },
        });
        materialByGradeUpper.set(gradeUpper, created);
        materialByGradeUpper.set(code, created);
      } else {
        const updated = await prisma.material.update({
          where: { id: existingMat.id },
          data: {
            name: m.name ? String(m.name) : existingMat.name,
            standard: m.standard !== undefined ? (m.standard ? String(m.standard) : null) : existingMat.standard,
            densityKgM3:
              m.densityKgM3 !== undefined && m.densityKgM3 !== null
                ? toDec(m.densityKgM3, '7850')
                : existingMat.densityKgM3,
            yieldStrengthMpa:
              m.yieldStrengthMpa !== undefined
                ? m.yieldStrengthMpa !== null
                  ? toDec(m.yieldStrengthMpa)
                  : null
                : existingMat.yieldStrengthMpa,
            tensileStrengthMpa:
              m.tensileStrengthMpa !== undefined
                ? m.tensileStrengthMpa !== null
                  ? toDec(m.tensileStrengthMpa)
                  : null
                : existingMat.tensileStrengthMpa,
            active: m.active !== undefined ? Boolean(m.active) : true,
          },
        });
        materialByGradeUpper.set(gradeUpper, updated);
        materialByGradeUpper.set(code, updated);
      }
      summary.materialsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Material ${grade}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitProgress('warehouses', 'همگام‌سازی انبارها و موقعیت‌ها...', 0.14);
  // 3. Warehouses & WarehouseLocations (matches Prisma Warehouse schema: address, managerName, active — no `location` column)
  const warehouses: any[] = Array.isArray(inventoryPayload.warehouses) ? inventoryPayload.warehouses : [];
  for (const w of warehouses) {
    const code = String(w.code || w.id || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.warehouse.findFirst({ where: { code } });
      const resolvedAddress =
        w.address !== undefined
          ? w.address
            ? String(w.address)
            : null
          : w.location !== undefined
            ? w.location
              ? String(w.location)
              : null
            : existing?.address ?? null;
      const resolvedManagerName =
        w.managerName !== undefined
          ? w.managerName
            ? String(w.managerName)
            : null
          : existing?.managerName ?? null;
      const whData = {
        name: String(w.name || code),
        type: inferWarehouseType(w.type, code),
        address: resolvedAddress,
        managerName: resolvedManagerName,
        active: w.active !== undefined ? Boolean(w.active) : true,
      };
      let dbWarehouse = existing;
      if (!existing) {
        dbWarehouse = await prisma.warehouse.create({
          data: {
            id: w.id ? String(w.id) : undefined,
            code,
            ...whData,
          },
        });
      } else {
        dbWarehouse = await prisma.warehouse.update({
          where: { id: existing.id },
          data: whData,
        });
      }

      // Sync child WarehouseLocation records when provided
      const whLocModel = (prisma as any).warehouseLocation;
      if (dbWarehouse && whLocModel && Array.isArray(w.locations) && w.locations.length > 0) {
        for (const locEntry of w.locations) {
          const locCode =
            typeof locEntry === 'string'
              ? locEntry.trim()
              : String(locEntry?.code || '').trim();
          if (!locCode) continue;
          const existingLoc = await whLocModel.findFirst({
            where: { warehouseId: dbWarehouse.id, code: locCode },
          });
          if (!existingLoc) {
            await whLocModel.create({
              data: {
                warehouseId: dbWarehouse.id,
                code: locCode,
                aisle: typeof locEntry === 'object' && locEntry?.aisle ? String(locEntry.aisle) : null,
                rack: typeof locEntry === 'object' && locEntry?.rack ? String(locEntry.rack) : null,
                shelf: typeof locEntry === 'object' && locEntry?.shelf ? String(locEntry.shelf) : null,
                bin: typeof locEntry === 'object' && locEntry?.bin ? String(locEntry.bin) : null,
                active: true,
              },
            });
          } else if (existingLoc.active === false) {
            await whLocModel.update({
              where: { id: existingLoc.id },
              data: { active: true },
            });
          }
        }
      }
      summary.warehousesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Warehouse ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitProgress('customers', 'همگام‌سازی مشتریان و تأمین‌کنندگان...', 0.2);
  // 4. Customers
  const customers: any[] = Array.isArray(inventoryPayload.customers) ? inventoryPayload.customers : [];
  const existingCustomers = await prisma.customer.findMany();
  const customerByCodeUpper = new Map(existingCustomers.map(c => [c.code.trim().toUpperCase(), c]));
  const customerById = new Map(existingCustomers.map(c => [c.id, c]));

  for (const cu of customers) {
    const code = String(cu.code || cu.id || '').trim().toUpperCase();
    if (!code) continue;
    const existingCust = customerByCodeUpper.get(code) || (cu.id ? customerById.get(String(cu.id)) : undefined);
    try {
      if (!existingCust) {
        const created = await prisma.customer.create({
          data: {
            id: cu.id ? String(cu.id) : undefined,
            code,
            name: String(cu.name || code),
            commercialCode: cu.commercialCode ? String(cu.commercialCode) : null,
            nationalId: cu.nationalId ? String(cu.nationalId) : null,
            economicCode: cu.economicCode ? String(cu.economicCode) : null,
            phone: cu.phone ? String(cu.phone) : null,
            contactPerson: cu.contactPerson ? String(cu.contactPerson) : null,
            address: cu.address ? String(cu.address) : null,
            active: cu.active !== undefined ? Boolean(cu.active) : true,
          },
        });
        customerByCodeUpper.set(code, created);
        customerById.set(created.id, created);
      } else {
        const updated = await prisma.customer.update({
          where: { id: existingCust.id },
          data: {
            name: String(cu.name || existingCust.name),
            commercialCode:
              cu.commercialCode !== undefined
                ? cu.commercialCode
                  ? String(cu.commercialCode)
                  : null
                : existingCust.commercialCode,
            nationalId:
              cu.nationalId !== undefined
                ? cu.nationalId
                  ? String(cu.nationalId)
                  : null
                : existingCust.nationalId,
            economicCode:
              cu.economicCode !== undefined
                ? cu.economicCode
                  ? String(cu.economicCode)
                  : null
                : existingCust.economicCode,
            phone: cu.phone !== undefined ? (cu.phone ? String(cu.phone) : null) : existingCust.phone,
            contactPerson:
              cu.contactPerson !== undefined
                ? cu.contactPerson
                  ? String(cu.contactPerson)
                  : null
                : existingCust.contactPerson,
            address: cu.address !== undefined ? (cu.address ? String(cu.address) : null) : existingCust.address,
            active: cu.active !== undefined ? Boolean(cu.active) : true,
          },
        });
        customerByCodeUpper.set(code, updated);
        customerById.set(updated.id, updated);
      }
      summary.customersSynced += 1;
    } catch (err) {
      summary.warnings.push(`Customer ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitProgress('shifts', 'همگام‌سازی شیفت‌های کاری...', 0.26);
  // 5. Shifts (matches Prisma Shift schema: startTime, endTime, breakDurationMin, productiveHours, active — no `effectiveMinutes`)
  const shifts: any[] = Array.isArray(inventoryPayload.shifts) ? inventoryPayload.shifts : [];
  for (const s of shifts) {
    const code = String(s.code || s.id || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.shift.findFirst({ where: { code } });
      const breakDurationMin =
        s.breakDurationMin !== undefined && Number.isFinite(Number(s.breakDurationMin))
          ? Math.max(0, Math.round(Number(s.breakDurationMin)))
          : existing?.breakDurationMin ?? 60;
      const derivedProductiveHours =
        s.productiveHours !== undefined && Number.isFinite(Number(s.productiveHours))
          ? toDec(s.productiveHours, '7.5')
          : s.effectiveMinutes !== undefined && Number.isFinite(Number(s.effectiveMinutes))
            ? toDec(Number((Number(s.effectiveMinutes) / 60).toFixed(2)), '7.5')
            : existing?.productiveHours ?? toDec(7.5, '7.5');
      const shiftData = {
        name: String(s.name || code),
        startTime: String(s.startTime || existing?.startTime || '07:00'),
        endTime: String(s.endTime || existing?.endTime || '15:00'),
        breakDurationMin,
        productiveHours: derivedProductiveHours,
        active: s.active !== undefined ? Boolean(s.active) : true,
      };
      if (!existing) {
        await prisma.shift.create({
          data: {
            id: s.id ? String(s.id) : undefined,
            code,
            ...shiftData,
          },
        });
      } else {
        await prisma.shift.update({
          where: { id: existing.id },
          data: shiftData,
        });
      }
      summary.shiftsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Shift ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Load authoritative existing parts from PostgreSQL (never resurrect deleted legacy ECU parts)
  const dbParts = await prisma.part.findMany({
    where: { active: true },
    select: {
      id: true,
      partNumber: true,
      name: true,
      category: true,
      unitId: true,
      materialId: true,
      thicknessMm: true,
      weightNetKg: true,
      weightGrossKg: true,
      active: true,
    },
  });
  const dbPartById = new Map(dbParts.map(p => [p.id, p]));
  const dbPartByCodeUpper = new Map(dbParts.map(p => [p.partNumber.trim().toUpperCase(), p]));

  const resolveExistingDbPart = (partId?: string, partCode?: string) => {
    const codeUpper = String(partCode || '').trim().toUpperCase();
    if (codeUpper && dbPartByCodeUpper.has(codeUpper)) return dbPartByCodeUpper.get(codeUpper);
    const idTrim = String(partId || '').trim();
    if (idTrim && dbPartById.has(idTrim)) return dbPartById.get(idTrim);
    return null;
  };

  emitProgress('operations', 'همگام‌سازی عملیات استاندارد...', 0.32);
  // 6. Standard Operations (deduplicated by code; merge by code across DBs to prevent OP_10/OP_20 ID collisions)
  const rawOperations: any[] = Array.isArray(inventoryPayload.operations) ? inventoryPayload.operations : [];
  const dedupOpsMap = new Map<string, any>();
  for (const op of rawOperations) {
    const codeKey = String(op?.code || '').trim().toUpperCase();
    if (!codeKey || !op?.name) continue;
    dedupOpsMap.set(codeKey, op);
  }
  const operations = Array.from(dedupOpsMap.values());
  const existingDbOpsStep6 = await prisma.operation.findMany({
    select: { id: true, code: true },
  });
  const existingOpByCodeUpper = new Map(
    existingDbOpsStep6.map(o => [o.code.trim().toUpperCase(), o])
  );
  for (let opIdx = 0; opIdx < operations.length; opIdx++) {
    const op = operations[opIdx];
    const codeKey = String(op.code).trim().toUpperCase();
    emitProgress(
      'operations',
      'همگام‌سازی عملیات استاندارد...',
      0.32 + 0.06 * ((opIdx + 1) / Math.max(1, operations.length)),
      `${opIdx + 1} از ${operations.length} (${op.code})`,
      opIdx + 1,
      operations.length,
    );
    try {
      const matchedExisting = existingOpByCodeUpper.get(codeKey);
      const targetOpId = matchedExisting?.id || (op.id ? String(op.id).trim() : undefined);
      const saved = await upsertMasterOperationInDb(
        { ...op, id: targetOpId },
        targetOpId,
        prisma,
        { mergeOnCodeMatch: true }
      );
      existingOpByCodeUpper.set(codeKey, { id: saved.id, code: saved.code });
      summary.operationsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `Operation ${op.code}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  emitProgress('machines', 'همگام‌سازی ماشین‌آلات و قابلیت‌ها...', 0.4);
  // 7. Machines & Machine Capabilities
  const machines: any[] = Array.isArray(inventoryPayload.machines) ? inventoryPayload.machines : [];
  const existingMachines = await prisma.machine.findMany();
  const machineByCodeUpper = new Map(existingMachines.map(m => [m.code.trim().toUpperCase(), m]));
  const machineById = new Map(existingMachines.map(m => [m.id, m]));
  const allDbOperationsForCapabilities = await prisma.operation.findMany();
  const existingMachineCapRows =
    typeof (prisma as any).machineCapability?.findMany === 'function'
      ? await (prisma as any).machineCapability.findMany({
          select: { machineId: true, operationId: true },
        })
      : [];
  const existingMachineCapSet = new Set<string>(
    existingMachineCapRows.map((c: any) => `${c.machineId}::${c.operationId}`),
  );
  const missingMachineCaps: Array<{
    machineId: string;
    operationId: string;
    maxTonnage: any;
    efficiencyFactor: Prisma.Decimal;
    isPreferred: boolean;
  }> = [];

  for (let mIdx = 0; mIdx < machines.length; mIdx++) {
    const m = machines[mIdx];
    const code = String(m.code || m.id || '').trim().toUpperCase();
    if (!code) continue;
    emitProgress(
      'machines',
      'همگام‌سازی ماشین‌آلات و قابلیت‌ها...',
      0.4 + 0.07 * ((mIdx + 1) / Math.max(1, machines.length)),
      `دستگاه ${mIdx + 1} از ${machines.length} (${code})`,
      mIdx + 1,
      machines.length,
    );
    const existingMachine = machineByCodeUpper.get(code) || (m.id ? machineById.get(String(m.id)) : undefined);
    try {
      const tonnage =
        m.tonnage !== undefined && m.tonnage !== null && Number.isFinite(Number(m.tonnage))
          ? toDec(m.tonnage)
          : m.tonnageCapacity !== undefined && m.tonnageCapacity !== null && Number.isFinite(Number(m.tonnageCapacity))
            ? toDec(m.tonnageCapacity)
            : existingMachine?.tonnageCapacity ?? null;
      const machineData = {
        name: String(m.name || existingMachine?.name || code),
        machineType: mapMachineType(m),
        tonnageCapacity: tonnage,
        hallLocation: String(m.hallLocation || m.location || existingMachine?.hallLocation || 'سالن پرس'),
        status: mapMachineStatus(m.status ?? existingMachine?.status),
        active: m.active !== undefined ? Boolean(m.active) : true,
      };
      let savedDbMachine = existingMachine;
      if (!existingMachine) {
        const created = await prisma.machine.create({
          data: {
            id: m.id ? String(m.id) : undefined,
            code,
            ...machineData,
          },
        });
        machineByCodeUpper.set(code, created);
        machineById.set(created.id, created);
        savedDbMachine = created;
      } else {
        const updated = await prisma.machine.update({
          where: { id: existingMachine.id },
          data: machineData,
        });
        machineByCodeUpper.set(code, updated);
        machineById.set(updated.id, updated);
        savedDbMachine = updated;
      }

      if (savedDbMachine) {
        const rawCapProcessTypes = new Set<string>();
        if (Array.isArray(m.capabilities)) {
          for (const cap of m.capabilities) {
            const pt = String(cap || '').trim().toUpperCase();
            if (pt) rawCapProcessTypes.add(pt);
          }
        }
        if (m.processType) {
          rawCapProcessTypes.add(String(m.processType).trim().toUpperCase());
        }
        if (rawCapProcessTypes.size > 0) {
          const matchingOps = allDbOperationsForCapabilities.filter(op =>
            rawCapProcessTypes.has(String(op.processType || '').trim().toUpperCase())
          );
          for (const op of matchingOps) {
            const capKey = `${savedDbMachine.id}::${op.id}`;
            if (existingMachineCapSet.has(capKey)) continue;
            existingMachineCapSet.add(capKey);
            missingMachineCaps.push({
              machineId: savedDbMachine.id,
              operationId: op.id,
              maxTonnage: savedDbMachine.tonnageCapacity,
              efficiencyFactor: toDec(1),
              isPreferred:
                String(m.processType || '').trim().toUpperCase() ===
                String(op.processType || '').trim().toUpperCase(),
            });
          }
        }
      }
      summary.machinesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Machine ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (missingMachineCaps.length > 0) {
    if (typeof (prisma as any).machineCapability?.createMany === 'function') {
      await (prisma as any).machineCapability.createMany({
        data: missingMachineCaps,
        skipDuplicates: true,
      });
    } else {
      for (const cap of missingMachineCaps) {
        await prisma.machineCapability.upsert({
          where: {
            machineId_operationId: {
              machineId: cap.machineId,
              operationId: cap.operationId,
            },
          },
          update: {},
          create: cap,
        });
      }
    }
  }

  emitProgress('dies', 'همگام‌سازی قالب‌ها و ابزارآلات...', 0.48);
  // 8. Dies (skip orphan legacy dies whose part no longer exists in DB)
  const dies: any[] = Array.isArray(inventoryPayload.dies) ? inventoryPayload.dies : [];
  const existingDies = await prisma.die.findMany();
  const dieByCodeUpper = new Map(existingDies.map(d => [d.code.trim().toUpperCase(), d]));
  const dieById = new Map(existingDies.map(d => [d.id, d]));

  for (let dIdx = 0; dIdx < dies.length; dIdx++) {
    const d = dies[dIdx];
    const code = String(d.code || d.id || '').trim().toUpperCase();
    if (!code) continue;
    emitProgress(
      'dies',
      'همگام‌سازی قالب‌ها و ابزارآلات...',
      0.48 + 0.07 * ((dIdx + 1) / Math.max(1, dies.length)),
      `قالب ${dIdx + 1} از ${dies.length} (${code})`,
      dIdx + 1,
      dies.length,
    );
    const existingDie = dieByCodeUpper.get(code) || (d.id ? dieById.get(String(d.id)) : undefined);
    const part = resolveExistingDbPart(d.partId, d.partCode);
    if (!existingDie && !part) {
      summary.skippedOrphans.push(`Die ${code} (missing part ${d.partCode || d.partId})`);
      continue;
    }
    try {
      const dieData = {
        name: String(d.name || existingDie?.name || code),
        partId: part ? part.id : existingDie!.partId,
        dieType: mapDieType(d),
        tonnageRequired: toDec(d.requiredTonnage ?? d.tonnageRequired ?? existingDie?.tonnageRequired ?? 0),
        totalStrokeTarget: Number.isFinite(Number(d.strokeLifeTarget ?? d.totalStrokeTarget))
          ? Math.round(Number(d.strokeLifeTarget ?? d.totalStrokeTarget))
          : existingDie?.totalStrokeTarget ?? 200000,
        currentStrokes: Number.isFinite(Number(d.currentStrokes))
          ? Math.round(Number(d.currentStrokes))
          : existingDie?.currentStrokes ?? 0,
        status: mapDieStatus(d.status ?? existingDie?.status),
        storageLocation:
          d.storageLocation !== undefined
            ? d.storageLocation
              ? String(d.storageLocation)
              : null
            : d.location !== undefined
              ? d.location
                ? String(d.location)
                : null
              : existingDie?.storageLocation ?? null,
        active: d.active !== undefined ? Boolean(d.active) : true,
      };
      if (!existingDie) {
        const created = await prisma.die.create({
          data: {
            id: d.id ? String(d.id) : undefined,
            code,
            ...dieData,
          },
        });
        dieByCodeUpper.set(code, created);
        dieById.set(created.id, created);
      } else {
        const updated = await prisma.die.update({
          where: { id: existingDie.id },
          data: dieData,
        });
        dieByCodeUpper.set(code, updated);
        dieById.set(updated.id, updated);
      }
      summary.diesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Die ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  emitProgress('routings', 'همگام‌سازی مسیرهای تولید (Routings)...', 0.56);
  // 9. Part Routes & Route Operations (only for parts existing in DB)
  const routings: any[] = Array.isArray(inventoryPayload.routings) ? inventoryPayload.routings : [];
  for (let rIdx = 0; rIdx < routings.length; rIdx++) {
    const rtg = routings[rIdx];
    const part = resolveExistingDbPart(rtg.partId, rtg.partCode);
    if (!part) {
      summary.skippedOrphans.push(
        `Routing ${rtg.id || rtg.partCode} (missing part ${rtg.partCode || rtg.partId})`
      );
      continue;
    }
    if (!Array.isArray(rtg.operations) || rtg.operations.length === 0) continue;
    emitProgress(
      'routings',
      'همگام‌سازی مسیرهای تولید (Routings)...',
      0.56 + 0.1 * ((rIdx + 1) / Math.max(1, routings.length)),
      `مسیر ${rIdx + 1} از ${routings.length} (${part.partNumber})`,
      rIdx + 1,
      routings.length,
    );
    try {
      await upsertRoutingInDb(
        {
          ...rtg,
          partId: part.id,
          partCode: part.partNumber,
          partName: part.name,
        },
        rtg.id ? String(rtg.id) : undefined,
        undefined,
        prisma
      );
      summary.routingsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `Routing ${rtg.id || part.partNumber}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  emitProgress('boms', 'همگام‌سازی ساختار درخت محصول (BOM)...', 0.67);
  // 10. Advanced Multi-Level BOMs -> PostgreSQL `boms` + `bom_items` (only when assembly & all components exist in DB)
  const advancedBoms: any[] = Array.isArray(inventoryPayload.advancedBoms)
    ? inventoryPayload.advancedBoms
    : [];
  for (let bIdx = 0; bIdx < advancedBoms.length; bIdx++) {
    const bom = advancedBoms[bIdx];
    const assemblyPart = resolveExistingDbPart(bom.assemblyPartId, bom.assemblyPartCode);
    if (!assemblyPart) {
      summary.skippedOrphans.push(
        `BOM ${bom.id || bom.assemblyPartCode} (missing assembly part ${bom.assemblyPartCode || bom.assemblyPartId})`
      );
      continue;
    }
    const rawComponents = Array.isArray(bom.components) ? bom.components : [];
    if (rawComponents.length === 0) continue;

    const compRefs = collectBomComponentCodes(rawComponents);
    const missingComp = compRefs.find(ref => !resolveExistingDbPart(ref.id, ref.code));
    if (missingComp) {
      summary.skippedOrphans.push(
        `BOM ${bom.id || assemblyPart.partNumber} (missing component ${missingComp.code || missingComp.id})`
      );
      continue;
    }

    emitProgress(
      'boms',
      'همگام‌سازی ساختار درخت محصول (BOM)...',
      0.67 + 0.08 * ((bIdx + 1) / Math.max(1, advancedBoms.length)),
      `BOM ${bIdx + 1} از ${advancedBoms.length} (${assemblyPart.partNumber})`,
      bIdx + 1,
      advancedBoms.length,
    );
    try {
      await upsertBomInDb(
        {
          ...bom,
          assemblyPartId: assemblyPart.id,
          assemblyPartCode: assemblyPart.partNumber,
          assemblyPartName: assemblyPart.name,
        },
        bom.id ? String(bom.id) : undefined,
        undefined,
        prisma
      );
      summary.bomsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `BOM ${bom.id || assemblyPart.partNumber}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  emitProgress('contracts', 'همگام‌سازی قراردادهای متریال...', 0.76);
  // 11. Material Contracts & Commercial Lines
  const existingContracts = await prisma.materialContract.findMany();
  const contractByNumber = new Map(existingContracts.map(c => [c.contractNumber.trim(), c]));
  const contractById = new Map(existingContracts.map(c => [c.id, c]));

  for (let cIdx = 0; cIdx < contracts.length; cIdx++) {
    const c = contracts[cIdx];
    const contractNumber = String(c.contractNumber || c.id || '').trim();
    if (!contractNumber) continue;
    emitProgress(
      'contracts',
      'همگام‌سازی قراردادهای متریال...',
      0.76 + 0.05 * ((cIdx + 1) / Math.max(1, contracts.length)),
      `قرارداد ${cIdx + 1} از ${contracts.length} (${contractNumber})`,
      cIdx + 1,
      contracts.length,
    );
    try {
      let dbContract =
        contractByNumber.get(contractNumber) || (c.id ? contractById.get(String(c.id)) : undefined);

      // Resolve customer
      const supplierText = String(c.supplierName || c.customerName || '').trim();
      let cust =
        (c.customerId ? customerById.get(String(c.customerId)) : undefined) ||
        (c.customerCode ? customerByCodeUpper.get(String(c.customerCode).trim().toUpperCase()) : undefined) ||
        (supplierText.includes('ساپکو') ? customerByCodeUpper.get('CUST-SAPCO') : undefined) ||
        customerByCodeUpper.get('CUST-SAPCO') ||
        [...customerById.values()][0];

      if (!cust) {
        cust = await prisma.customer.create({
          data: {
            code: 'CUST-SAPCO',
            name: supplierText || 'شرکت ساپکو',
            active: true,
          },
        });
        customerByCodeUpper.set(cust.code.toUpperCase(), cust);
        customerById.set(cust.id, cust);
      }

      // Resolve material
      const gradeKey = String(c.materialGrade || '').trim().toUpperCase();
      const mat =
        (gradeKey ? materialByGradeUpper.get(gradeKey) : undefined) ||
        [...materialByGradeUpper.values()][0];
      if (!mat) {
        summary.warnings.push(`Contract ${contractNumber}: no material available`);
        continue;
      }

      const resolvedThickness =
        c.thicknessMm !== undefined && c.thicknessMm !== null && Number.isFinite(Number(c.thicknessMm))
          ? toDec(c.thicknessMm)
          : dbContract?.thicknessMm ?? null;

      if (!dbContract) {
        dbContract = await prisma.materialContract.create({
          data: {
            id: c.id ? String(c.id) : undefined,
            contractNumber,
            supplierCustomerId: cust.id,
            title: String(c.title || contractNumber),
            materialId: mat.id,
            thicknessMm: resolvedThickness,
            totalAllocatedWeightKg: toDec(c.allocatedWeightKg ?? c.totalAllocatedWeightKg ?? 0),
            receivedWeightKg: toDec(c.totalReceivedKg ?? c.receivedWeightKg ?? 0),
            startDate: parseDateSafe(c.startDate),
            endDate: parseDateSafe(c.endDate),
            status: mapContractStatus(c.status),
            notes: c.notes ? String(c.notes) : null,
          },
        });
        contractByNumber.set(contractNumber, dbContract);
        contractById.set(dbContract.id, dbContract);
      } else {
        dbContract = await prisma.materialContract.update({
          where: { id: dbContract.id },
          data: {
            supplierCustomerId: cust.id,
            title: String(c.title || dbContract.title),
            materialId: mat.id,
            thicknessMm: resolvedThickness,
            totalAllocatedWeightKg: toDec(c.allocatedWeightKg ?? c.totalAllocatedWeightKg ?? dbContract.totalAllocatedWeightKg),
            receivedWeightKg: toDec(c.totalReceivedKg ?? c.receivedWeightKg ?? dbContract.receivedWeightKg),
            startDate: c.startDate ? parseDateSafe(c.startDate, dbContract.startDate) : dbContract.startDate,
            endDate: c.endDate ? parseDateSafe(c.endDate, dbContract.endDate) : dbContract.endDate,
            status: mapContractStatus(c.status),
            notes: c.notes !== undefined ? (c.notes ? String(c.notes) : null) : dbContract.notes,
          },
        });
        contractByNumber.set(contractNumber, dbContract);
        contractById.set(dbContract.id, dbContract);
      }

      const rawStatusStr = String(c.status || '').trim().toUpperCase();
      const baseNotes = c.notes !== undefined ? (c.notes ? String(c.notes).replace(/\s*\[STATUS:SUSPENDED\]\s*/g, '').trim() : '') : (dbContract?.notes || '').replace(/\s*\[STATUS:SUSPENDED\]\s*/g, '').trim();
      const encodedNotes = rawStatusStr === 'SUSPENDED' ? (baseNotes ? `${baseNotes}\n[STATUS:SUSPENDED]` : '[STATUS:SUSPENDED]') : (baseNotes || null);
      if (dbContract && encodedNotes !== dbContract.notes) {
        dbContract = await prisma.materialContract.update({
          where: { id: dbContract.id },
          data: { notes: encodedNotes },
        });
        contractByNumber.set(contractNumber, dbContract);
        contractById.set(dbContract.id, dbContract);
      }

      // Sync commercial lines (create, update, and prune removed lines with zero delivered/received qty)
      const commercialLines: any[] = Array.isArray(c.commercialLines) ? c.commercialLines : [];
      const keptLineIds: string[] = [];
      for (let idx = 0; idx < commercialLines.length; idx++) {
        const cl = commercialLines[idx];
        const clPart = resolveExistingDbPart(cl.partId, cl.partCode);
        if (!clPart) continue;
        const clId = String(cl.id || `${dbContract.id}-${clPart.partNumber}-${idx}`);
        keptLineIds.push(clId);
        const existingLine = await prisma.contractCommercialLine.findFirst({ where: { id: clId } });
        const lineData = {
          lineType: String(cl.lineType || 'CUSTOMER_SUPPLIED_MATERIAL'),
          partId: clPart.id,
          partCode: clPart.partNumber,
          partName: String(cl.partName || clPart.name),
          contractQty: toDec(cl.contractQty ?? 0),
          contractWeightKg: toDec(cl.contractWeightKg ?? 0),
          deliveredOrReceivedQty: toDec(cl.deliveredOrReceivedQty ?? 0),
          deliveredOrReceivedKg: toDec(cl.deliveredOrReceivedKg ?? 0),
          remainingQty: toDec(cl.remainingQty ?? 0),
          remainingKg: toDec(cl.remainingKg ?? 0),
          unit: String(cl.unit || 'KG'),
          notes: cl.notes ? String(cl.notes) : null,
        };
        if (!existingLine) {
          await prisma.contractCommercialLine.create({
            data: {
              id: clId,
              contractId: dbContract.id,
              ...lineData,
            },
          });
        } else {
          await prisma.contractCommercialLine.update({
            where: { id: existingLine.id },
            data: lineData,
          });
        }
      }
      await prisma.contractCommercialLine.deleteMany({
        where: {
          contractId: dbContract.id,
          ...(keptLineIds.length > 0 ? { id: { notIn: keptLineIds } } : {}),
          deliveredOrReceivedQty: { lte: 0 },
          deliveredOrReceivedKg: { lte: 0 },
        },
      });

      summary.contractsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `Contract ${contractNumber}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  emitProgress('manufacturing_orders', 'همگام‌سازی دستورات تولید و مراحل WIP...', 0.82);
  // 11.5 Manufacturing Orders, Production Operations & WIP Transfers
  // Fault-isolated per MO and supports both CREATE and idempotent UPDATE so real shop-floor MOs
  // always synchronize reliably between PC and VPS even if another snapshot entity has an issue.
  const rawMos: any[] = Array.isArray(wipPayload?.manufacturingOrders)
    ? wipPayload.manufacturingOrders
    : [];
  const syncedMoByNumber = new Map<string, { id: string; moNumber: string; partId: string }>();
  const syncedMoBySnapshotId = new Map<string, { id: string; moNumber: string; partId: string }>();
  const syncedOpBySnapshotId = new Map<string, string>();

  if (rawMos.length > 0) {
    const [existingMos, existingLocations, existingDbOps, existingWhs, existingUnits] = await Promise.all([
      prisma.manufacturingOrder.findMany({ select: { id: true, moNumber: true, partId: true } }),
      prisma.warehouseLocation.findMany({ select: { id: true, code: true, warehouseId: true } }),
      prisma.operation.findMany({ select: { id: true, code: true, name: true } }),
      prisma.warehouse.findMany({ select: { id: true, code: true, type: true } }),
      prisma.unitOfMeasure.findMany({ select: { id: true, code: true } }),
    ]);

    for (const m of existingMos) {
      syncedMoByNumber.set(m.moNumber.trim().toUpperCase(), m);
      syncedMoBySnapshotId.set(m.id, m);
    }

    const locationByCodeUpper = new Map(
      existingLocations.map(l => [l.code.trim().toUpperCase(), l])
    );
    const dbOpByCodeUpper = new Map(existingDbOps.map(o => [o.code.trim().toUpperCase(), o]));
    const fallbackDbOpId = existingDbOps[0]?.id || null;
    const whByCodeUpper = new Map(existingWhs.map(w => [w.code.trim().toUpperCase(), w]));
    const whById = new Map(existingWhs.map(w => [w.id, w]));
    const defaultWipWh =
      existingWhs.find(w => w.type === 'WIP') || existingWhs[0] || null;
    const defaultFgWh =
      existingWhs.find(w => w.type === 'FINISHED_GOODS') || defaultWipWh;
    const defaultPcsUnit =
      existingUnits.find(u => u.code.trim().toUpperCase() === 'PCS') || existingUnits[0] || null;

    // Sort parents before child sub-MOs so parentMoId resolves cleanly
    const orderedMos = [...rawMos].sort((a, b) => {
      const aChild = a?.parentMoId || a?.parentMoNumber ? 1 : 0;
      const bChild = b?.parentMoId || b?.parentMoNumber ? 1 : 0;
      return aChild - bChild;
    });

    for (let moIdx = 0; moIdx < orderedMos.length; moIdx++) {
      const mo = orderedMos[moIdx];
      const moNumber = String(mo?.moNumber || mo?.id || '').trim();
      if (!moNumber) continue;
      emitProgress(
        'manufacturing_orders',
        'همگام‌سازی دستورات تولید و مراحل WIP...',
        0.82 + 0.08 * ((moIdx + 1) / Math.max(1, orderedMos.length)),
        `دستور تولید ${moIdx + 1} از ${orderedMos.length} (${moNumber})`,
        moIdx + 1,
        orderedMos.length,
      );
      const moNumberKey = moNumber.toUpperCase();

      const part = resolveExistingDbPart(mo.partId, mo.partCode);
      if (!part) {
        summary.skippedOrphans.push(
          `MO ${moNumber} (missing part ${mo.partCode || mo.partId})`
        );
        continue;
      }

      try {
        // Resolve route in target DB: exact routingId -> active default route for part -> any route for part
        let route = mo.routingId
          ? await prisma.partRoute.findFirst({
              where: { id: String(mo.routingId), partId: part.id },
              include: { operations: { orderBy: { stepNumber: 'asc' } } },
            })
          : null;
        if (!route) {
          route = await prisma.partRoute.findFirst({
            where: { partId: part.id, status: 'ACTIVE' },
            include: { operations: { orderBy: { stepNumber: 'asc' } } },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
        }
        if (!route) {
          route = await prisma.partRoute.findFirst({
            where: { partId: part.id },
            include: { operations: { orderBy: { stepNumber: 'asc' } } },
            orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
          });
        }
        if (!route) {
          summary.warnings.push(
            `MO ${moNumber}: مسیر تولید (PartRoute) برای قطعه ${part.partNumber} در دیتابیس مقصد یافت نشد`
          );
          continue;
        }

        const existingMo =
          syncedMoByNumber.get(moNumberKey) ||
          (mo.id ? syncedMoBySnapshotId.get(String(mo.id)) : undefined);

        const parentRef =
          (mo.parentMoNumber
            ? syncedMoByNumber.get(String(mo.parentMoNumber).trim().toUpperCase())
            : undefined) ||
          (mo.parentMoId ? syncedMoBySnapshotId.get(String(mo.parentMoId)) : undefined);

        const scheduledStartDate = parseDateSafe(
          mo.startDate ?? mo.scheduledStartDate ?? mo.createdAt
        );
        const scheduledEndDate = parseDateSafe(
          mo.dueDate ?? mo.scheduledEndDate,
          new Date(scheduledStartDate.getTime() + 7 * 86400_000)
        );
        const closedAt = mo.closedAt ? parseDateSafe(mo.closedAt) : null;

        const moData = {
          partId: part.id,
          routeId: route.id,
          targetQty: toDec(mo.targetQuantity ?? mo.targetQty ?? 0),
          initialInputQty: toDec(mo.initialInputQuantity ?? mo.initialInputQty ?? 0),
          completedQty: toDec(mo.completedQuantity ?? mo.completedQty ?? 0),
          scrapQty: toDec(mo.totalScrapQuantity ?? mo.scrapQty ?? 0),
          totalReworkQty: toDec(mo.totalReworkQuantity ?? mo.totalReworkQty ?? 0),
          totalRejectedQty: toDec(mo.totalRejectedQuantity ?? mo.totalRejectedQty ?? 0),
          parentMoId: parentRef && parentRef.id !== existingMo?.id ? parentRef.id : null,
          bomId: mo.bomId ? String(mo.bomId) : null,
          scheduledStartDate,
          scheduledEndDate,
          closedAt,
          status: mapMoStatus(mo.status),
          notes: mo.notes ? String(mo.notes) : null,
          createdByName: mo.createdBy ? String(mo.createdBy) : mo.createdByName ? String(mo.createdByName) : null,
        };

        let dbMo: { id: string; moNumber: string; partId: string };
        if (!existingMo) {
          const created = await prisma.manufacturingOrder.create({
            data: {
              id: mo.id ? String(mo.id) : undefined,
              moNumber,
              ...moData,
            },
            select: { id: true, moNumber: true, partId: true },
          });
          dbMo = created;
        } else {
          const updated = await prisma.manufacturingOrder.update({
            where: { id: existingMo.id },
            data: moData,
            select: { id: true, moNumber: true, partId: true },
          });
          dbMo = updated;
        }

        syncedMoByNumber.set(moNumberKey, dbMo);
        syncedMoBySnapshotId.set(dbMo.id, dbMo);
        if (mo.id) syncedMoBySnapshotId.set(String(mo.id), dbMo);

        // Sync operations for this MO
        const snapshotOps: any[] = Array.isArray(mo.operations) && mo.operations.length > 0
          ? mo.operations
          : route.operations.map((rOp, idx) => ({
              stepNumber: rOp.stepNumber,
              sequence: idx + 1,
              stepCode: rOp.stepCode,
              stepName: rOp.stepName,
              machineId: rOp.machineId,
              dieMoldId: rOp.dieId,
              standardCycleTimeSec: rOp.standardCycleTimeSec,
              scrapNormPercent: Number(rOp.scrapNormPercent || 0),
              status: idx === 0 ? 'READY' : 'PENDING',
            }));

        const routeOpByStep = new Map(route.operations.map(ro => [ro.stepNumber, ro]));
        const routeOpByCode = new Map(
          route.operations.map(ro => [String(ro.stepCode || '').trim().toUpperCase(), ro])
        );

        const existingProdOps = await prisma.productionOperation.findMany({
          where: { manufacturingOrderId: dbMo.id },
          select: { id: true, stepNumber: true },
        });
        const existingProdOpByStep = new Map(existingProdOps.map(op => [op.stepNumber, op]));

        for (let idx = 0; idx < snapshotOps.length; idx++) {
          const sOp = snapshotOps[idx];
          const stepNumber = Number.isFinite(Number(sOp.stepNumber))
            ? Math.round(Number(sOp.stepNumber))
            : (idx + 1) * 10;
          const stepCode = String(sOp.stepCode || `OP${stepNumber}`).trim();
          const stepCodeKey = stepCode.toUpperCase();
          const matchedRouteOp =
            routeOpByStep.get(stepNumber) || routeOpByCode.get(stepCodeKey) || route.operations[idx];

          const resolvedOpId =
            matchedRouteOp?.operationId ||
            dbOpByCodeUpper.get(stepCodeKey)?.id ||
            route.operations[0]?.operationId ||
            fallbackDbOpId;
          if (!resolvedOpId) continue;

          const resolvedMachineId =
            sOp.machineId && machineById.has(String(sOp.machineId))
              ? String(sOp.machineId)
              : matchedRouteOp?.machineId && machineById.has(matchedRouteOp.machineId)
                ? matchedRouteOp.machineId
                : null;
          const resolvedDieId =
            sOp.dieMoldId && dieById.has(String(sOp.dieMoldId))
              ? String(sOp.dieMoldId)
              : matchedRouteOp?.dieId && dieById.has(matchedRouteOp.dieId)
                ? matchedRouteOp.dieId
                : null;

          const locCode = sOp.warehouseLocation
            ? String(sOp.warehouseLocation).trim()
            : sOp.warehouseLocationCode
              ? String(sOp.warehouseLocationCode).trim()
              : null;
          const matchedLoc = locCode ? locationByCodeUpper.get(locCode.toUpperCase()) : undefined;

          const opPayload = {
            operationId: resolvedOpId,
            routeOperationId: matchedRouteOp?.id || null,
            sequence: Number.isFinite(Number(sOp.sequence)) ? Math.round(Number(sOp.sequence)) : idx + 1,
            stepCode,
            stepName: String(sOp.stepName || matchedRouteOp?.stepName || `مرحله ${stepNumber}`),
            plannedMachineId: resolvedMachineId,
            plannedDieId: resolvedDieId,
            plannedQty: toDec(sOp.plannedQty ?? mo.targetQuantity ?? mo.targetQty ?? 0),
            waitingInputQty: toDec(sOp.waitingInputQty ?? 0),
            inProgressQty: toDec(sOp.inProgressQty ?? 0),
            outputGoodQty: toDec(sOp.goodOutputQty ?? sOp.outputGoodQty ?? 0),
            outputScrapQty: toDec(sOp.scrapQty ?? sOp.outputScrapQty ?? 0),
            outputReworkQty: toDec(sOp.reworkQty ?? sOp.outputReworkQty ?? 0),
            outputRejectedQty: toDec(sOp.rejectedQty ?? sOp.outputRejectedQty ?? 0),
            readyForTransferQty: toDec(sOp.readyForTransferQty ?? 0),
            transferredQty: toDec(sOp.transferredQty ?? 0),
            warehouseLocationCode: locCode,
            warehouseId: matchedLoc?.warehouseId || null,
            locationId: matchedLoc?.id || null,
            standardCycleTimeSec: Number.isFinite(Number(sOp.standardCycleTimeSec))
              ? Math.round(Number(sOp.standardCycleTimeSec))
              : matchedRouteOp?.standardCycleTimeSec ?? 0,
            scrapNormPercent: toDec(
              sOp.scrapNormPercent ?? matchedRouteOp?.scrapNormPercent ?? 0
            ),
            status: mapProductionOpStatus(sOp.status),
            lastActivityAt: sOp.lastActivityAt ? parseDateSafe(sOp.lastActivityAt) : null,
          };

          const existingOp = existingProdOpByStep.get(stepNumber);
          let dbOpId: string;
          if (!existingOp) {
            const createdOp = await prisma.productionOperation.create({
              data: {
                id: sOp.id && !existingProdOps.some(e => e.id === String(sOp.id)) ? String(sOp.id) : undefined,
                manufacturingOrderId: dbMo.id,
                stepNumber,
                ...opPayload,
              },
              select: { id: true },
            });
            dbOpId = createdOp.id;
            existingProdOpByStep.set(stepNumber, { id: createdOp.id, stepNumber });
          } else {
            await prisma.productionOperation.update({
              where: { id: existingOp.id },
              data: opPayload,
            });
            dbOpId = existingOp.id;
          }
          if (sOp.id) syncedOpBySnapshotId.set(String(sOp.id), dbOpId);
        }

        summary.manufacturingOrdersSynced += 1;
      } catch (err) {
        summary.warnings.push(
          `MO ${moNumber}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // Sync inter-operation WIP transfers idempotently
    const rawTransfers: any[] = Array.isArray(wipPayload?.wipTransfers)
      ? wipPayload.wipTransfers
      : [];
    if (rawTransfers.length > 0 && defaultWipWh && defaultPcsUnit) {
      const existingTransfers = await prisma.productionTransfer.findMany({
        select: { id: true, transferNumber: true },
      });
      const transferByNumber = new Map(
        existingTransfers.map(t => [t.transferNumber.trim().toUpperCase(), t])
      );

      for (const tr of rawTransfers) {
        const transferNumber = String(tr?.transferNumber || tr?.id || '').trim();
        if (!transferNumber) continue;
        const trKey = transferNumber.toUpperCase();
        const dbMo =
          (tr.moNumber ? syncedMoByNumber.get(String(tr.moNumber).trim().toUpperCase()) : undefined) ||
          (tr.moId ? syncedMoBySnapshotId.get(String(tr.moId)) : undefined);
        const part = resolveExistingDbPart(tr.partId, tr.partCode);
        if (!dbMo || !part) continue;

        try {
          const fromLoc = tr.fromLocation
            ? locationByCodeUpper.get(String(tr.fromLocation).trim().toUpperCase())
            : undefined;
          const toLoc = tr.toLocation
            ? locationByCodeUpper.get(String(tr.toLocation).trim().toUpperCase())
            : undefined;
          const fromWhId =
            fromLoc?.warehouseId ||
            (tr.fromLocation ? whByCodeUpper.get(String(tr.fromLocation).trim().toUpperCase())?.id : undefined) ||
            defaultWipWh.id;
          const toWhId =
            toLoc?.warehouseId ||
            (tr.toLocation ? whByCodeUpper.get(String(tr.toLocation).trim().toUpperCase())?.id : undefined) ||
            (tr.toOperationId === 'STORE-FINISHED' && defaultFgWh ? defaultFgWh.id : defaultWipWh.id);

          const trData = {
            fromStageOperationId: tr.fromOperationId
              ? syncedOpBySnapshotId.get(String(tr.fromOperationId)) || String(tr.fromOperationId)
              : null,
            toStageOperationId:
              tr.toOperationId && tr.toOperationId !== 'STORE-FINISHED'
                ? syncedOpBySnapshotId.get(String(tr.toOperationId)) || String(tr.toOperationId)
                : null,
            fromWarehouseId: whById.has(fromWhId) ? fromWhId : defaultWipWh.id,
            toWarehouseId: whById.has(toWhId) ? toWhId : defaultWipWh.id,
            fromLocationId: fromLoc?.id || null,
            toLocationId: toLoc?.id || null,
            fromLocationCode: tr.fromLocation ? String(tr.fromLocation) : null,
            toLocationCode: tr.toLocation ? String(tr.toLocation) : null,
            fromStepNumber: Number.isFinite(Number(tr.fromStepNumber)) ? Math.round(Number(tr.fromStepNumber)) : null,
            toStepNumber: Number.isFinite(Number(tr.toStepNumber)) ? Math.round(Number(tr.toStepNumber)) : null,
            fromStepName: tr.fromStepName ? String(tr.fromStepName) : null,
            toStepName: tr.toStepName ? String(tr.toStepName) : null,
            quantity: toDec(tr.quantity ?? 0),
            unitId: part.unitId || defaultPcsUnit.id,
            dispatchedByName: tr.dispatchedBy ? String(tr.dispatchedBy) : null,
            dispatchedAt: parseDateSafe(tr.dispatchedAt),
            receivedByName: tr.receivedBy ? String(tr.receivedBy) : null,
            receivedAt: tr.receivedAt ? parseDateSafe(tr.receivedAt) : null,
            rejectionReason: tr.rejectionReason ? String(tr.rejectionReason) : null,
            status: mapTransferStatus(tr.status),
            notes: tr.notes ? String(tr.notes) : null,
          };

          const existingTr = transferByNumber.get(trKey);
          if (!existingTr) {
            const createdTr = await prisma.productionTransfer.create({
              data: {
                id: tr.id ? String(tr.id) : undefined,
                transferNumber,
                manufacturingOrderId: dbMo.id,
                partId: part.id,
                ...trData,
              },
              select: { id: true, transferNumber: true },
            });
            transferByNumber.set(trKey, createdTr);
          } else {
            await prisma.productionTransfer.update({
              where: { id: existingTr.id },
              data: trData,
            });
          }
          summary.productionTransfersSynced += 1;
        } catch (err) {
          summary.warnings.push(
            `Transfer ${transferNumber}: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }
  }

  emitProgress('transactional_backfill', 'همگام‌سازی اسناد انبار، سفارشات و کاردکس...', 0.91);
  // 12. Remaining transactional entities (physicalCoils, customerOrders, inventoryDocuments, reservations)
  const hasTransactionalEntities =
    (Array.isArray(inventoryPayload.physicalCoils) && inventoryPayload.physicalCoils.length > 0) ||
    (Array.isArray(inventoryPayload.customerOrders) && inventoryPayload.customerOrders.length > 0) ||
    (Array.isArray(inventoryPayload.inventoryDocuments) && inventoryPayload.inventoryDocuments.length > 0) ||
    (Array.isArray(inventoryPayload.reservations) && inventoryPayload.reservations.length > 0);

  if (hasTransactionalEntities) {
    try {
      // Filter out orphan legacy dies/routings from the copy passed to backfill so transactional backfill succeeds cleanly.
      // MOs and WIP transfers were already synced idempotently with per-MO fault isolation in Step 11.5.
      const sanitizedInvPayload = {
        ...inventoryPayload,
        dies: dies.filter(d => Boolean(resolveExistingDbPart(d.partId, d.partCode))),
        routings: routings.filter(r => Boolean(resolveExistingDbPart(r.partId, r.partCode))),
      };
      const sanitizedWipPayload = {
        ...(wipPayload || {}),
        manufacturingOrders: [],
        wipTransfers: [],
      };
      const report = await runSnapshotToRelationalBackfill(
        prisma,
        {
          inventoryPayload: sanitizedInvPayload,
          wipPayload: sanitizedWipPayload,
        },
        { mode: 'apply', reconcileCoilWeights: true }
      );
      summary.backfillInserts = report.summary.totalPlannedInserts;
    } catch (err) {
      summary.warnings.push(
        `Transactional backfill skipped: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  emitProgress('coils_and_logs', 'همگام‌سازی کلاف‌ها و لاگ‌های کارگاهی...', 0.96);
  // 13. Fault-isolated sync of Physical Coils, CoilIssueReturnRecords (کلاف تحویلی به دستور ساخت),
  // and ProductionActivityLogs so cross-device Push/Pull ALWAYS preserves issued coil weights & shop-floor logs
  // even if Step 12 transactional backfill was skipped or had no new documents.
  try {
    const rawCoils: any[] = Array.isArray(inventoryPayload.physicalCoils)
      ? inventoryPayload.physicalCoils
      : [];
    const existingCoils = prisma.physicalCoil?.findMany
      ? await prisma.physicalCoil.findMany({
          select: { id: true, coilId: true, coilPackNumber: true },
        })
      : [];
    const coilByDbId = new Map(existingCoils.map(c => [c.id, c]));
    const coilByCodeUpper = new Map(existingCoils.map(c => [c.coilId.trim().toUpperCase(), c]));
    const coilByPackUpper = new Map(
      existingCoils
        .filter(c => Boolean(c.coilPackNumber))
        .map(c => [c.coilPackNumber.trim().toUpperCase(), c])
    );

    const existingWhs = prisma.warehouse?.findMany
      ? await prisma.warehouse.findMany({ select: { id: true, code: true, type: true } })
      : [];
    const existingLocs = prisma.warehouseLocation?.findMany
      ? await prisma.warehouseLocation.findMany({ select: { id: true, code: true, warehouseId: true } })
      : [];
    const whByCode = new Map(existingWhs.map(w => [w.code.trim().toUpperCase(), w]));
    const whById = new Map(existingWhs.map(w => [w.id, w]));
    const locByCode = new Map(existingLocs.map(l => [l.code.trim().toUpperCase(), l]));
    const rawWh = existingWhs.find(w => w.type === 'RAW_MATERIALS') || existingWhs[0];

    if (rawWh && rawCoils.length > 0 && prisma.physicalCoil?.create) {
      for (const c of rawCoils) {
        const coilCode = String(c.coilId || c.coilPackNumber || c.id || '').trim();
        if (!coilCode) continue;
        const part = resolveExistingDbPart(c.partId, c.partCode);
        const gradeKey = String(c.materialGrade || '').trim().toUpperCase();
        const mat = (gradeKey ? materialByGradeUpper.get(gradeKey) : undefined) || [...materialByGradeUpper.values()][0];
        const loc = c.warehouseLocationCode
          ? locByCode.get(String(c.warehouseLocationCode).trim().toUpperCase())
          : undefined;
        const wh =
          (c.warehouseId ? whByCode.get(String(c.warehouseId).trim().toUpperCase()) || whById.get(String(c.warehouseId)) : undefined) ||
          (loc ? whById.get(loc.warehouseId) : undefined) ||
          rawWh;

        const existingCoil =
          (c.id ? coilByDbId.get(String(c.id)) : undefined) ||
          coilByCodeUpper.get(coilCode.toUpperCase());

        try {
          if (!existingCoil) {
            const createdCoil = await prisma.physicalCoil.create({
              data: {
                id: c.id ? String(c.id) : undefined,
                coilId: coilCode,
                coilPackNumber: String(c.coilPackNumber || coilCode),
                partId: part?.id || null,
                materialId: mat?.id || null,
                heatNumber: c.heatNumber ? String(c.heatNumber) : null,
                thicknessMm: toDec(c.thicknessMm ?? part?.thicknessMm ?? 1),
                widthMm: toDec(c.widthMm ?? 1000),
                originalWeightKg: toDec(c.originalWeightKg ?? c.remainingWeightKg ?? 0),
                remainingWeightKg: toDec(c.remainingWeightKg ?? c.originalWeightKg ?? 0),
                warehouseId: wh.id,
                warehouseLocationId: loc?.id || null,
                ownership: String(c.ownership || 'COMPANY_OWNED'),
                qualityStatus: String(c.qualityStatus || 'AVAILABLE'),
                physicalStatus: String(c.physicalStatus || 'AVAILABLE'),
                supplierName: c.supplierName ? String(c.supplierName) : null,
                receiptDate: parseDateSafe(c.receiptDate),
              },
              select: { id: true, coilId: true, coilPackNumber: true },
            });
            coilByDbId.set(createdCoil.id, createdCoil);
            coilByCodeUpper.set(createdCoil.coilId.trim().toUpperCase(), createdCoil);
            if (createdCoil.coilPackNumber) {
              coilByPackUpper.set(createdCoil.coilPackNumber.trim().toUpperCase(), createdCoil);
            }
          } else {
            await prisma.physicalCoil.update({
              where: { id: existingCoil.id },
              data: {
                partId: part?.id ?? undefined,
                remainingWeightKg: toDec(c.remainingWeightKg ?? c.originalWeightKg ?? 0),
                physicalStatus: c.physicalStatus ? String(c.physicalStatus) : undefined,
                qualityStatus: c.qualityStatus ? String(c.qualityStatus) : undefined,
              },
            });
          }
        } catch (err) {
          summary.warnings.push(`PhysicalCoil ${coilCode}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // Collect CoilIssueReturnRecords from both inventoryPayload.coilIssueRecords and rawMos[*].coilIssueRecords
    const combinedCirRecords: any[] = [];
    const seenCirKeys = new Set<string>();
    const pushCirCandidate = (rec: any, fallbackMo?: any) => {
      if (!rec || typeof rec !== 'object') return;
      const docNum = String(rec.documentNumber || rec.recordNumber || rec.id || '').trim();
      const key = `${rec.id || ''}::${docNum}`;
      if (seenCirKeys.has(key)) return;
      seenCirKeys.add(key);
      combinedCirRecords.push({
        ...rec,
        documentNumber: docNum,
        moNumber: rec.moNumber || fallbackMo?.moNumber || rec.manufacturingOrderId,
        rawManufacturingOrderId: rec.rawManufacturingOrderId || fallbackMo?.id || rec.manufacturingOrderId,
      });
    };

    if (Array.isArray(inventoryPayload.coilIssueRecords)) {
      for (const r of inventoryPayload.coilIssueRecords) pushCirCandidate(r);
    }
    for (const mo of rawMos) {
      if (Array.isArray(mo?.coilIssueRecords)) {
        for (const r of mo.coilIssueRecords) pushCirCandidate(r, mo);
      }
    }

    if (combinedCirRecords.length > 0 && prisma.coilIssueReturnRecord?.findMany) {
      const [existingCirs, existingProdOpsAll, existingDocsAll] = await Promise.all([
        prisma.coilIssueReturnRecord.findMany({
          select: { id: true, documentNumber: true, coilId: true, manufacturingOrderId: true },
        }),
        prisma.productionOperation?.findMany
          ? prisma.productionOperation.findMany({
              select: { id: true, manufacturingOrderId: true, stepNumber: true },
            })
          : Promise.resolve([]),
        prisma.inventoryDocument?.findMany
          ? prisma.inventoryDocument.findMany({
              select: { id: true, documentNumber: true },
            })
          : Promise.resolve([]),
      ]);
      const cirById = new Map(existingCirs.map(r => [r.id, r]));
      const cirByDocNum = new Map(existingCirs.map(r => [r.documentNumber.trim().toUpperCase(), r]));
      const prodOpById = new Map(existingProdOpsAll.map(o => [o.id, o]));
      const prodOpByMoStep = new Map(
        existingProdOpsAll.map(o => [`${o.manufacturingOrderId}::${o.stepNumber}`, o])
      );
      const docById = new Map(existingDocsAll.map(d => [d.id, d]));

      for (const rec of combinedCirRecords) {
        const docNum = String(rec.documentNumber || rec.recordNumber || rec.id || '').trim();
        if (!docNum) continue;

        const resolvedCoil =
          (rec.coilId ? coilByDbId.get(String(rec.coilId)) || coilByCodeUpper.get(String(rec.coilId).trim().toUpperCase()) : undefined) ||
          (rec.coilCode ? coilByCodeUpper.get(String(rec.coilCode).trim().toUpperCase()) : undefined) ||
          (rec.coilPackNumber ? coilByPackUpper.get(String(rec.coilPackNumber).trim().toUpperCase()) : undefined);
        if (!resolvedCoil) continue;

        const moCandidates = [
          rec.moNumber,
          rec.manufacturingOrderId,
          rec.rawManufacturingOrderId,
        ]
          .map(v => String(v || '').trim())
          .filter(Boolean);
        let resolvedMo: { id: string; moNumber: string; partId: string } | undefined;
        for (const cand of moCandidates) {
          resolvedMo = syncedMoByNumber.get(cand.toUpperCase()) || syncedMoBySnapshotId.get(cand);
          if (resolvedMo) break;
        }

        const resolvedPart =
          resolveExistingDbPart(rec.partId, rec.partCode) ||
          (resolvedMo ? dbPartById.get(resolvedMo.partId) : undefined);

        let resolvedOpId: string | null = null;
        if (rec.productionOperationId) {
          const mappedOpId = syncedOpBySnapshotId.get(String(rec.productionOperationId)) || String(rec.productionOperationId);
          if (prodOpById.has(mappedOpId)) resolvedOpId = mappedOpId;
        }
        if (!resolvedOpId && resolvedMo) {
          const stepNum = Number.isFinite(Number(rec.operationStep)) ? Math.round(Number(rec.operationStep)) : 10;
          resolvedOpId = prodOpByMoStep.get(`${resolvedMo.id}::${stepNum}`)?.id || null;
        }

        const resolvedContract =
          (rec.contractId ? contractById.get(String(rec.contractId)) : undefined) ||
          (rec.contractNumber ? contractByNumber.get(String(rec.contractNumber).trim()) : undefined);

        const resolvedInvDocId =
          rec.inventoryDocumentId && docById.has(String(rec.inventoryDocumentId))
            ? String(rec.inventoryDocumentId)
            : null;

        const cirPayload = {
          coilId: resolvedCoil.id,
          inventoryDocumentId: resolvedInvDocId,
          contractId: resolvedContract?.id || null,
          partId: resolvedPart?.id || null,
          productionOperationId: resolvedOpId,
          manufacturingOrderId: resolvedMo?.id || null,
          documentNumber: docNum,
          issuedWeightKg: toDec(rec.issuedWeightKg ?? 0),
          consumedWeightKg: toDec(rec.consumedWeightKg ?? 0),
          returnedWeightKg: toDec(rec.returnedWeightKg ?? 0),
          outstandingWeightKg: toDec(rec.outstandingWeightKg ?? 0),
          varianceWeightKg: toDec(rec.varianceWeightKg ?? rec.scrappedKg ?? 0),
          status: String(rec.status || 'ISSUED'),
          issuedAt: parseDateSafe(rec.issuedAt),
          returnedAt: rec.returnedAt ? parseDateSafe(rec.returnedAt) : null,
          notes: rec.notes ? String(rec.notes) : null,
        };

        try {
          const existingCir =
            (rec.id ? cirById.get(String(rec.id)) : undefined) ||
            cirByDocNum.get(docNum.toUpperCase());
          if (!existingCir) {
            const createdCir = await prisma.coilIssueReturnRecord.create({
              data: {
                id: rec.id ? String(rec.id) : undefined,
                ...cirPayload,
              },
              select: { id: true, documentNumber: true, coilId: true, manufacturingOrderId: true },
            });
            cirById.set(createdCir.id, createdCir);
            cirByDocNum.set(createdCir.documentNumber.trim().toUpperCase(), createdCir);
          } else {
            await prisma.coilIssueReturnRecord.update({
              where: { id: existingCir.id },
              data: cirPayload,
            });
          }
        } catch (err) {
          summary.warnings.push(`CoilIssueReturnRecord ${docNum}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // Sync ProductionActivityLogs from wipPayload.productionLogs
    const rawLogs: any[] = Array.isArray(wipPayload?.productionLogs)
      ? wipPayload.productionLogs
      : [];
    if (rawLogs.length > 0 && prisma.productionActivityLog?.findMany) {
      const [existingLogs, existingProdOpsAll] = await Promise.all([
        prisma.productionActivityLog.findMany({ select: { id: true } }),
        prisma.productionOperation?.findMany
          ? prisma.productionOperation.findMany({
              select: { id: true, manufacturingOrderId: true, stepNumber: true },
            })
          : Promise.resolve([]),
      ]);
      const existingLogIds = new Set(existingLogs.map(l => l.id));
      const prodOpById = new Map(existingProdOpsAll.map(o => [o.id, o]));
      const prodOpByMoStep = new Map(
        existingProdOpsAll.map(o => [`${o.manufacturingOrderId}::${o.stepNumber}`, o])
      );

      for (const log of rawLogs) {
        if (!log?.id || existingLogIds.has(String(log.id))) continue;
        const dbMo =
          (log.moNumber ? syncedMoByNumber.get(String(log.moNumber).trim().toUpperCase()) : undefined) ||
          (log.moId ? syncedMoBySnapshotId.get(String(log.moId)) : undefined);
        if (!dbMo) continue;

        const stepNumber = Number.isFinite(Number(log.stepNumber)) ? Math.round(Number(log.stepNumber)) : 10;
        let resolvedOpId: string | null = null;
        if (log.operationId) {
          const mapped = syncedOpBySnapshotId.get(String(log.operationId)) || String(log.operationId);
          if (prodOpById.has(mapped)) resolvedOpId = mapped;
        }
        if (!resolvedOpId) {
          resolvedOpId = prodOpByMoStep.get(`${dbMo.id}::${stepNumber}`)?.id || null;
        }
        const resolvedPart = resolveExistingDbPart(log.partId, log.partCode);

        try {
          await prisma.productionActivityLog.create({
            data: {
              id: String(log.id),
              manufacturingOrderId: dbMo.id,
              moNumber: dbMo.moNumber,
              partId: resolvedPart?.id || dbMo.partId,
              productionOperationId: resolvedOpId,
              stepNumber,
              stepName: String(log.stepName || `OP-${stepNumber}`),
              activityType: String(log.activityType || 'PRODUCTION_RUN'),
              quantity: toDec(log.quantity ?? 0),
              goodQty: log.goodQty != null ? toDec(log.goodQty) : null,
              scrapQty: log.scrapQty != null ? toDec(log.scrapQty) : null,
              reworkQty: log.reworkQty != null ? toDec(log.reworkQty) : null,
              rejectedQty: log.rejectedQty != null ? toDec(log.rejectedQty) : null,
              operatorName: String(log.operatorName || 'اپراتور تولید'),
              machineId: log.machineId && machineById.has(String(log.machineId)) ? String(log.machineId) : null,
              scrapReason: log.scrapReason ? String(log.scrapReason) : null,
              notes: log.notes ? String(log.notes) : null,
              timestamp: parseDateSafe(log.timestamp),
            },
          });
          existingLogIds.add(String(log.id));
        } catch {
          // ignore individual duplicate log error
        }
      }
    }
  } catch (err) {
    summary.warnings.push(
      `CoilIssueReturnRecord/ActivityLog sync warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 13.5 Ensure MO-scoped staging StockBalance & InventoryTransaction rows exist for active synced WIP operations
  // so recording production in PostgreSQL immediately after Pull from snapshot/AI Studio never fails with zero staging kardex.
  try {
    if (
      prisma.manufacturingOrder?.findMany &&
      prisma.stockBalance?.findFirst &&
      prisma.inventoryTransaction?.findMany &&
      prisma.user?.findFirst
    ) {
      const systemUser = await prisma.user.findFirst({ select: { id: true } });
      if (systemUser) {
        const activeMos = await prisma.manufacturingOrder.findMany({
          where: { status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] } },
          include: {
            part: { select: { id: true, unitId: true, weightNetKg: true, weightGrossKg: true } },
            operations: {
              include: {
                operation: { select: { processType: true } },
              },
            },
          },
        });
        const allLocs = await prisma.warehouseLocation.findMany({
          select: { id: true, code: true, warehouseId: true },
        });
        const locByIdMap = new Map(allLocs.map(l => [l.id, l]));
        const locByCodeMap = new Map(allLocs.map(l => [l.code.trim().toUpperCase(), l]));
        const now = new Date();

        for (const mo of activeMos) {
          if (!mo.part) continue;
          const unitWt = Number(mo.part.weightNetKg || mo.part.weightGrossKg || 0);
          for (const op of mo.operations || []) {
            const stageQty =
              Number(op.waitingInputQty || 0) +
              Number(op.inProgressQty || 0) +
              Number(op.readyForTransferQty || 0);
            if (stageQty <= 1e-6) continue;

            const loc =
              (op.locationId ? locByIdMap.get(op.locationId) : undefined) ||
              (op.warehouseLocationCode
                ? locByCodeMap.get(op.warehouseLocationCode.trim().toUpperCase())
                : undefined);
            if (!loc) continue;

            const existingMoTx = await prisma.inventoryTransaction.findMany({
              where: {
                manufacturingOrderId: mo.id,
                partId: mo.partId,
                warehouseId: loc.warehouseId,
                locationId: loc.id,
                qualityStatus: 'AVAILABLE',
                postingStatus: 'POSTED',
              },
              select: { quantitySigned: true },
            });
            if (existingMoTx.length > 0) continue;

            const hasAdjustmentAtBucket = await prisma.inventoryTransaction.findFirst({
              where: {
                partId: mo.partId,
                warehouseId: loc.warehouseId,
                locationId: loc.id,
                postingStatus: 'POSTED',
                OR: [
                  { transactionType: { in: ['ADJUSTMENT_POS', 'ADJUSTMENT_NEG'] } },
                  { document: { referenceType: 'PHYSICAL_COUNT' } },
                ],
              },
              select: { id: true },
            });
            if (hasAdjustmentAtBucket) continue;

            const deltaWeight = Math.round(stageQty * unitWt * 1_000_000) / 1_000_000;
            const existingBal = await prisma.stockBalance.findFirst({
              where: {
                partId: mo.partId,
                warehouseId: loc.warehouseId,
                locationId: loc.id,
                materialLotId: null,
                physicalCoilId: null,
                ownership: 'COMPANY_OWNED',
                contractId: null,
                qualityStatus: 'AVAILABLE',
              },
            });

            // Skip seeding WIP staging kardex if an existing stock balance already holds stock at this location
            // (prevents double-counting on repeated syncs when stock came from ledger documents).
            if (existingBal && Number(existingBal.quantityOnHand || 0) >= stageQty - 1e-6) {
              continue;
            }

            let qtyAfter = stageQty;
            let kgAfter = deltaWeight;
            if (existingBal) {
              qtyAfter = Math.round((Number(existingBal.quantityOnHand || 0) + stageQty) * 1_000_000) / 1_000_000;
              const availAfter =
                Math.round((Number(existingBal.quantityAvailable || 0) + stageQty) * 1_000_000) / 1_000_000;
              kgAfter = Math.round((Number(existingBal.weightKgOnHand || 0) + deltaWeight) * 1_000_000) / 1_000_000;
              const kgAvailAfter =
                Math.round((Number(existingBal.weightKgAvailable || 0) + deltaWeight) * 1_000_000) / 1_000_000;
              await prisma.stockBalance.update({
                where: { id: existingBal.id },
                data: {
                  quantityOnHand: toDec(qtyAfter),
                  quantityAvailable: toDec(availAfter),
                  weightKgOnHand: toDec(kgAfter),
                  weightKgAvailable: toDec(kgAvailAfter),
                  lastTransactionAt: now,
                },
              });
            } else {
              await prisma.stockBalance.create({
                data: {
                  partId: mo.partId,
                  warehouseId: loc.warehouseId,
                  locationId: loc.id,
                  materialLotId: null,
                  physicalCoilId: null,
                  ownership: 'COMPANY_OWNED',
                  contractId: null,
                  contractNumber: null,
                  qualityStatus: 'AVAILABLE',
                  quantityOnHand: toDec(stageQty),
                  quantityReserved: toDec(0),
                  quantityAvailable: toDec(stageQty),
                  weightKgOnHand: toDec(deltaWeight),
                  weightKgReserved: toDec(0),
                  weightKgAvailable: toDec(deltaWeight),
                  lastTransactionAt: now,
                },
              });
            }

            await prisma.inventoryTransaction.create({
              data: {
                transactionNumber: `TRX-SYNC-STG-${mo.moNumber}-OP${op.stepNumber}-${Date.now().toString(36).toUpperCase()}`,
                partId: mo.partId,
                productionOperationId: op.id,
                warehouseId: loc.warehouseId,
                locationId: loc.id,
                transactionType: 'INBOUND',
                quantity: toDec(stageQty),
                quantitySigned: toDec(stageQty),
                unitId: mo.part.unitId,
                weightKg: toDec(deltaWeight),
                weightKgSigned: toDec(deltaWeight),
                ownership: 'COMPANY_OWNED',
                contractId: null,
                contractNumber: null,
                qualityStatus: 'AVAILABLE',
                balanceAfter: toDec(qtyAfter),
                balanceKgAfter: toDec(kgAfter),
                transactionDate: now,
                postingStatus: 'POSTED',
                createdByUserId: systemUser.id,
                manufacturingOrderId: mo.id,
              },
            });
          }
        }
      }
    }
  } catch (err) {
    summary.warnings.push(
      `WIP staging balance sync warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 14. Sync Purchase Requisitions + Lines
  try {
    const rawPrs: any[] = Array.isArray(inventoryPayload?.purchaseRequisitions)
      ? inventoryPayload.purchaseRequisitions
      : [];
    if (
      rawPrs.length > 0 &&
      typeof prisma.purchaseRequisition?.upsert === 'function' &&
      typeof prisma.unitOfMeasure?.findMany === 'function'
    ) {
      const unitsAll = await prisma.unitOfMeasure.findMany({ select: { id: true, code: true } });
      const unitByIdMap = new Map(unitsAll.map(u => [u.id, u.id]));
      const unitByCodeMap = new Map(unitsAll.map(u => [u.code.trim().toUpperCase(), u.id]));
      const fallbackUnitId = unitByCodeMap.get('PCS') || unitsAll[0]?.id;
      const validPrStatuses = new Set(['OPEN', 'APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED', 'CLOSED', 'CANCELLED']);

      for (const pr of rawPrs) {
        const prNumber = String(pr?.prNumber || '').trim();
        if (!prNumber) continue;
        const rawStatus = String(pr?.status || 'OPEN').trim().toUpperCase();
        const status = (validPrStatuses.has(rawStatus) ? rawStatus : 'OPEN') as any;

        const inputLines: any[] =
          Array.isArray(pr?.lines) && pr.lines.length > 0
            ? pr.lines
            : pr?.materialCode || pr?.partId
              ? [
                  {
                    partId: pr.partId,
                    partCode: pr.materialCode,
                    unitCode: pr.unit || 'KG',
                    requestedQty: pr.quantity ?? 0,
                    requestedWeightKg: pr.unit === 'KG' ? pr.quantity : null,
                    receivedQty: 0,
                    requiredDate: pr.createdAt || new Date().toISOString(),
                    supplySource: 'MARKET_PURCHASE',
                    notes: pr.notes || null,
                    lineNumber: 1,
                  },
                ]
              : [];

        const resolvedLines: Array<{
          lineNumber: number;
          partId: string;
          unitId: string;
          requestedQty: Prisma.Decimal;
          requestedWeightKg: Prisma.Decimal | null;
          receivedQty: Prisma.Decimal;
          receivedWeightKg: Prisma.Decimal | null;
          mrpShortageAtCreation: Prisma.Decimal | null;
          requiredDate: Date;
          supplySource: 'MARKET_PURCHASE' | 'SAPCO_CONTRACT';
          materialContractId: string | null;
          status: any;
          notes: string | null;
        }> = [];

        for (let i = 0; i < inputLines.length; i += 1) {
          const ln = inputLines[i];
          const resolvedPart = resolveExistingDbPart(ln?.partId, ln?.partCode);
          if (!resolvedPart) continue;
          const resolvedUnitId =
            (ln?.unitId && unitByIdMap.get(String(ln.unitId))) ||
            (ln?.unitCode && unitByCodeMap.get(String(ln.unitCode).trim().toUpperCase())) ||
            resolvedPart.unitId ||
            fallbackUnitId;
          if (!resolvedUnitId) continue;
          const lineStatusRaw = String(ln?.status || status).trim().toUpperCase();
          const lineStatus = validPrStatuses.has(lineStatusRaw) ? lineStatusRaw : status;
          const contractHit =
            (ln?.materialContractId && contractById.get(String(ln.materialContractId))) ||
            (ln?.materialContractNumber && contractByNumber.get(String(ln.materialContractNumber).trim()));
          resolvedLines.push({
            lineNumber: Number.isFinite(Number(ln?.lineNumber)) ? Math.round(Number(ln.lineNumber)) : i + 1,
            partId: resolvedPart.id,
            unitId: resolvedUnitId,
            requestedQty: toDec(ln?.requestedQty ?? 0),
            requestedWeightKg: ln?.requestedWeightKg != null ? toDec(ln.requestedWeightKg) : null,
            receivedQty: toDec(ln?.receivedQty ?? 0),
            receivedWeightKg: ln?.receivedWeightKg != null ? toDec(ln.receivedWeightKg) : null,
            mrpShortageAtCreation: ln?.mrpShortageAtCreation != null ? toDec(ln.mrpShortageAtCreation) : null,
            requiredDate: parseDateSafe(ln?.requiredDate),
            supplySource: ln?.supplySource === 'SAPCO_CONTRACT' ? 'SAPCO_CONTRACT' : 'MARKET_PURCHASE',
            materialContractId: contractHit?.id || null,
            status: lineStatus,
            notes: ln?.notes ? String(ln.notes) : null,
          });
        }
        if (resolvedLines.length === 0) continue;

        try {
          const existingPr = await prisma.purchaseRequisition.findUnique({ where: { prNumber }, select: { id: true } });
          const prHeaderData = {
            status,
            mrpRunRef: pr.mrpRunRef ? String(pr.mrpRunRef) : null,
            mrpHorizonDays: Number.isFinite(Number(pr.mrpHorizonDays)) ? Math.round(Number(pr.mrpHorizonDays)) : null,
            mrpReferenceDate: pr.mrpReferenceDate ? parseDateSafe(pr.mrpReferenceDate) : null,
            requestedByName: pr.requestedByName || pr.requestedBy || null,
            approvedByName: pr.approvedByName || null,
            approvedAt: pr.approvedAt ? parseDateSafe(pr.approvedAt) : null,
            orderedByName: pr.orderedByName || null,
            orderedAt: pr.orderedAt ? parseDateSafe(pr.orderedAt) : null,
            externalOrderRef: pr.externalOrderRef || null,
            cancelledByName: pr.cancelledByName || null,
            cancelledAt: pr.cancelledAt ? parseDateSafe(pr.cancelledAt) : null,
            cancellationReason: pr.cancellationReason || null,
            notes: pr.notes || null,
          };
          const upsertedPr = existingPr
            ? await prisma.purchaseRequisition.update({
                where: { id: existingPr.id },
                data: prHeaderData,
                select: { id: true },
              })
            : await prisma.purchaseRequisition.create({
                data: {
                  id: pr.id ? String(pr.id) : undefined,
                  prNumber,
                  ...prHeaderData,
                },
                select: { id: true },
              });

          for (const line of resolvedLines) {
            const existingLine = await prisma.purchaseRequisitionLine.findFirst({
              where: { requisitionId: upsertedPr.id, lineNumber: line.lineNumber },
              select: { id: true },
            });
            if (existingLine) {
              await prisma.purchaseRequisitionLine.update({
                where: { id: existingLine.id },
                data: {
                  partId: line.partId,
                  unitId: line.unitId,
                  requestedQty: line.requestedQty,
                  requestedWeightKg: line.requestedWeightKg,
                  receivedQty: line.receivedQty,
                  receivedWeightKg: line.receivedWeightKg,
                  requiredDate: line.requiredDate,
                  supplySource: line.supplySource,
                  materialContractId: line.materialContractId,
                  status: line.status,
                  notes: line.notes,
                },
              });
            } else {
              await prisma.purchaseRequisitionLine.create({
                data: {
                  requisitionId: upsertedPr.id,
                  ...line,
                },
              });
            }
          }
        } catch (prErr) {
          summary.warnings.push(
            `PurchaseRequisition ${prNumber}: ${prErr instanceof Error ? prErr.message : String(prErr)}`
          );
        }
      }
    }
  } catch (err) {
    summary.warnings.push(
      `PurchaseRequisition sync warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  // 15. Sync Quality Inspections, NCRs & Rework Orders
  try {
    const qm = inventoryPayload?.qualityManagementState;
    if (qm && typeof qm === 'object' && typeof prisma.qualityInspection?.findUnique === 'function') {
      const [allWarehouses, allLots, allCoils, allDocs, allProdOps] = await Promise.all([
        prisma.warehouse.findMany({ select: { id: true, code: true } }),
        prisma.materialLot.findMany({ select: { id: true, lotNumber: true } }),
        prisma.physicalCoil.findMany({ select: { id: true, coilId: true, coilPackNumber: true } }),
        prisma.inventoryDocument.findMany({ select: { id: true, documentNumber: true } }),
        prisma.productionOperation.findMany({ select: { id: true, manufacturingOrderId: true, stepNumber: true } }),
      ]);
      const whById = new Map(allWarehouses.map(w => [w.id, w.id]));
      const whByCode = new Map(allWarehouses.map(w => [w.code.trim().toUpperCase(), w.id]));
      const lotById = new Map(allLots.map(l => [l.id, l.id]));
      const lotByNum = new Map(allLots.map(l => [l.lotNumber.trim().toUpperCase(), l.id]));
      const coilById = new Map(allCoils.map(c => [c.id, c.id]));
      const coilByCode = new Map(allCoils.map(c => [c.coilId.trim().toUpperCase(), c.id]));
      const docById = new Map(allDocs.map(d => [d.id, d.id]));
      const docByNum = new Map(allDocs.map(d => [d.documentNumber.trim().toUpperCase(), d.id]));
      const opById = new Map(allProdOps.map(o => [o.id, o.id]));

      const inspIdMap = new Map<string, string>();
      const ncrIdMap = new Map<string, string>();

      const resolveQmLinks = (rec: any) => {
        const partHit = resolveExistingDbPart(rec.partId, rec.partCode);
        const whId =
          (rec.warehouseId && whById.get(String(rec.warehouseId))) ||
          (rec.warehouseId && whByCode.get(String(rec.warehouseId).trim().toUpperCase())) ||
          null;
        const lotId =
          (rec.materialLotId && lotById.get(String(rec.materialLotId))) ||
          (rec.lotNumber && lotByNum.get(String(rec.lotNumber).trim().toUpperCase())) ||
          null;
        const coilId =
          (rec.physicalCoilId && coilById.get(String(rec.physicalCoilId))) ||
          (rec.coilId && (coilById.get(String(rec.coilId)) || coilByCode.get(String(rec.coilId).trim().toUpperCase()))) ||
          null;
        const moHit =
          (rec.moNumber && syncedMoByNumber.get(String(rec.moNumber).trim().toUpperCase())) ||
          (rec.moId && syncedMoBySnapshotId.get(String(rec.moId))) ||
          null;
        const mappedOp = rec.operationId ? syncedOpBySnapshotId.get(String(rec.operationId)) || String(rec.operationId) : null;
        const opId = mappedOp && opById.get(mappedOp) ? mappedOp : null;
        const contractHit =
          (rec.contractId && contractById.get(String(rec.contractId))) ||
          (rec.contractNumber && contractByNumber.get(String(rec.contractNumber).trim())) ||
          null;
        return {
          partId: partHit?.id || null,
          partRefId: String(rec.partId || partHit?.id || rec.partCode || 'UNKNOWN'),
          warehouseId: whId,
          warehouseRefId: rec.warehouseId ? String(rec.warehouseId) : null,
          materialLotId: lotId,
          physicalCoilId: coilId,
          coilRefId: rec.physicalCoilId || rec.coilId || null,
          manufacturingOrderId: moHit?.id || null,
          moRefId: rec.moId ? String(rec.moId) : null,
          productionOperationId: opId,
          operationRefId: rec.operationId ? String(rec.operationId) : null,
          materialContractId: contractHit?.id || null,
          contractRefId: rec.contractId ? String(rec.contractId) : null,
        };
      };

      const resolveDocRef = (idVal: any, numVal: any): string | null =>
        (idVal && docById.get(String(idVal))) ||
        (numVal && docByNum.get(String(numVal).trim().toUpperCase())) ||
        null;

      const rawInsps: any[] = Array.isArray(qm.inspections) ? qm.inspections : [];
      for (const ins of rawInsps) {
        const insNum = String(ins?.inspectionNumber || '').trim();
        if (!insNum) continue;
        try {
          const fk = resolveQmLinks(ins);
          const data: any = {
            inspectionType: ins.inspectionType || 'IN_PROCESS',
            status: ins.status || 'PENDING',
            decision: ins.decision || 'PENDING',
            resultingQualityStatus: ins.resultingQualityStatus || null,
            ...fk,
            partCode: String(ins.partCode || ''),
            partName: String(ins.partName || ''),
            warehouseName: ins.warehouseName || null,
            locationCode: ins.locationCode || null,
            balanceId: ins.balanceId || null,
            lotNumber: ins.lotNumber || null,
            heatNumber: ins.heatNumber || null,
            coilId: ins.coilId || null,
            coilPackNumber: ins.coilPackNumber || null,
            moNumber: ins.moNumber || null,
            operationCode: ins.operationCode || null,
            operationName: ins.operationName || null,
            contractNumber: ins.contractNumber || null,
            supplierName: ins.supplierName || null,
            ownership: ins.ownership || null,
            sourceDocumentNumber: ins.sourceDocumentNumber || null,
            inspectedQty: toDec(ins.inspectedQty ?? 0),
            acceptedQty: toDec(ins.acceptedQty ?? 0),
            rejectedQty: toDec(ins.rejectedQty ?? 0),
            reworkQty: toDec(ins.reworkQty ?? 0),
            unit: String(ins.unit || 'PCS'),
            weightKg: toDec(ins.weightKg ?? 0),
            checklist: Array.isArray(ins.checklist) ? ins.checklist : [],
            defectCodes: Array.isArray(ins.defectCodes) ? ins.defectCodes : [],
            defectCategory: ins.defectCategory || null,
            defectSummary: ins.defectSummary || null,
            notes: ins.notes || null,
            linkedQmDocumentId: resolveDocRef(ins.linkedQmDocumentId, ins.linkedQmDocumentNumber),
            linkedQmDocumentNumber: ins.linkedQmDocumentNumber || null,
            linkedNcrId: ins.linkedNcrId || null,
            linkedNcrNumber: ins.linkedNcrNumber || null,
            inspectorUid: String(ins.inspectorUid || 'USR-QC'),
            inspectorName: String(ins.inspectorName || 'بازرس کنترل کیفیت'),
            inspectedAt: parseDateSafe(ins.inspectedAt),
            decidedAt: ins.decidedAt ? parseDateSafe(ins.decidedAt) : null,
          };
          const existing = await prisma.qualityInspection.findUnique({ where: { inspectionNumber: insNum }, select: { id: true } });
          const saved = existing
            ? await prisma.qualityInspection.update({ where: { id: existing.id }, data, select: { id: true } })
            : await prisma.qualityInspection.create({
                data: { id: ins.id ? String(ins.id) : undefined, inspectionNumber: insNum, ...data },
                select: { id: true },
              });
          inspIdMap.set(String(ins.id || insNum), saved.id);
          inspIdMap.set(insNum, saved.id);
        } catch (insErr) {
          summary.warnings.push(`QualityInspection ${insNum}: ${insErr instanceof Error ? insErr.message : String(insErr)}`);
        }
      }

      const rawNcrs: any[] = Array.isArray(qm.ncrs) ? qm.ncrs : [];
      for (const ncr of rawNcrs) {
        const ncrNum = String(ncr?.ncrNumber || '').trim();
        if (!ncrNum) continue;
        try {
          const fk = resolveQmLinks(ncr);
          const resolvedInspId =
            (ncr.inspectionId && inspIdMap.get(String(ncr.inspectionId))) ||
            (ncr.inspectionNumber && inspIdMap.get(String(ncr.inspectionNumber))) ||
            null;
          const data: any = {
            title: String(ncr.title || ncrNum),
            sourceType: ncr.sourceType || 'IN_PROCESS_INSPECTION',
            severity: ncr.severity || 'MAJOR',
            category: ncr.category || 'OTHER',
            defectCode: String(ncr.defectCode || 'DEF-OTHER'),
            defectLabelFa: String(ncr.defectLabelFa || 'عدم انطباق کیفی'),
            status: ncr.status || 'OPEN',
            disposition: ncr.disposition || 'PENDING',
            resultingQualityStatus: ncr.resultingQualityStatus || null,
            inspectionId: resolvedInspId,
            inspectionNumber: ncr.inspectionNumber || null,
            ...fk,
            partCode: String(ncr.partCode || ''),
            partName: String(ncr.partName || ''),
            warehouseName: ncr.warehouseName || null,
            locationCode: ncr.locationCode || null,
            balanceId: ncr.balanceId || null,
            lotNumber: ncr.lotNumber || null,
            heatNumber: ncr.heatNumber || null,
            coilId: ncr.coilId || null,
            coilPackNumber: ncr.coilPackNumber || null,
            moNumber: ncr.moNumber || null,
            operationCode: ncr.operationCode || null,
            operationName: ncr.operationName || null,
            contractNumber: ncr.contractNumber || null,
            supplierName: ncr.supplierName || null,
            ownership: ncr.ownership || null,
            affectedQty: toDec(ncr.affectedQty ?? 0),
            containedQty: toDec(ncr.containedQty ?? 0),
            reworkedGoodQty: toDec(ncr.reworkedGoodQty ?? 0),
            scrappedQty: toDec(ncr.scrappedQty ?? 0),
            returnedToProductionQty: toDec(ncr.returnedToProductionQty ?? 0),
            returnedToSupplierQty: toDec(ncr.returnedToSupplierQty ?? 0),
            unit: String(ncr.unit || 'PCS'),
            weightKg: toDec(ncr.weightKg ?? 0),
            description: String(ncr.description || ''),
            containmentAction: ncr.containmentAction || null,
            containedAt: ncr.containedAt ? parseDateSafe(ncr.containedAt) : null,
            containedByName: ncr.containedByName || null,
            containmentQmDocId: resolveDocRef(ncr.containmentQmDocId, ncr.containmentQmDocNumber),
            containmentQmDocNumber: ncr.containmentQmDocNumber || null,
            rootCause: ncr.rootCause || null,
            correctiveAction: ncr.correctiveAction || null,
            dispositionNotes: ncr.dispositionNotes || null,
            dispositionedAt: ncr.dispositionedAt ? parseDateSafe(ncr.dispositionedAt) : null,
            dispositionedByName: ncr.dispositionedByName || null,
            dispositionDocId: resolveDocRef(ncr.dispositionDocId, ncr.dispositionDocNumber),
            dispositionDocNumber: ncr.dispositionDocNumber || null,
            linkedReworkOrderId: ncr.linkedReworkOrderId || null,
            linkedReworkNumber: ncr.linkedReworkNumber || null,
            closedAt: ncr.closedAt ? parseDateSafe(ncr.closedAt) : null,
            closedByName: ncr.closedByName || null,
            createdByUid: String(ncr.createdByUid || 'USR-QC'),
            createdByName: String(ncr.createdByName || 'بازرس کنترل کیفیت'),
          };
          const existing = await prisma.qualityNonconformance.findUnique({ where: { ncrNumber: ncrNum }, select: { id: true } });
          const saved = existing
            ? await prisma.qualityNonconformance.update({ where: { id: existing.id }, data, select: { id: true } })
            : await prisma.qualityNonconformance.create({
                data: { id: ncr.id ? String(ncr.id) : undefined, ncrNumber: ncrNum, ...data },
                select: { id: true },
              });
          ncrIdMap.set(String(ncr.id || ncrNum), saved.id);
          ncrIdMap.set(ncrNum, saved.id);
        } catch (ncrErr) {
          summary.warnings.push(`QualityNonconformance ${ncrNum}: ${ncrErr instanceof Error ? ncrErr.message : String(ncrErr)}`);
        }
      }

      const rawReworks: any[] = Array.isArray(qm.reworkOrders) ? qm.reworkOrders : [];
      for (const rw of rawReworks) {
        const rwNum = String(rw?.reworkNumber || '').trim();
        if (!rwNum) continue;
        const resolvedNcrId =
          (rw.ncrId && ncrIdMap.get(String(rw.ncrId))) ||
          (rw.ncrNumber && ncrIdMap.get(String(rw.ncrNumber))) ||
          null;
        if (!resolvedNcrId) continue;
        try {
          const fk = resolveQmLinks(rw);
          const resolvedInspId =
            (rw.inspectionId && inspIdMap.get(String(rw.inspectionId))) || null;
          const data: any = {
            ncrId: resolvedNcrId,
            ncrNumber: String(rw.ncrNumber || ''),
            inspectionId: resolvedInspId,
            ...fk,
            partCode: String(rw.partCode || ''),
            partName: String(rw.partName || ''),
            locationCode: rw.locationCode || null,
            balanceId: rw.balanceId || null,
            lotNumber: rw.lotNumber || null,
            coilId: rw.coilId || null,
            moNumber: rw.moNumber || null,
            sourceOperationCode: rw.sourceOperationCode || null,
            targetOperationCode: rw.targetOperationCode || null,
            contractNumber: rw.contractNumber || null,
            ownership: rw.ownership || null,
            plannedReworkQty: toDec(rw.plannedReworkQty ?? 0),
            completedGoodQty: toDec(rw.completedGoodQty ?? 0),
            scrappedQty: toDec(rw.scrappedQty ?? 0),
            remainingQty: toDec(rw.remainingQty ?? 0),
            unit: String(rw.unit || 'PCS'),
            weightKg: toDec(rw.weightKg ?? 0),
            status: rw.status || 'OPEN',
            instructions: String(rw.instructions || 'بازکاری و تایید مجدد کنترل کیفیت'),
            returnToProduction: rw.returnToProduction !== false,
            returnDocumentId: resolveDocRef(rw.returnDocumentId, rw.returnDocumentNumber),
            returnDocumentNumber: rw.returnDocumentNumber || null,
            scrapDocumentId: resolveDocRef(rw.scrapDocumentId, rw.scrapDocumentNumber),
            scrapDocumentNumber: rw.scrapDocumentNumber || null,
            assignedToName: rw.assignedToName || null,
            completionNotes: rw.completionNotes || null,
            createdByUid: String(rw.createdByUid || 'USR-QC'),
            createdByName: String(rw.createdByName || 'بازرس کنترل کیفیت'),
            completedAt: rw.completedAt ? parseDateSafe(rw.completedAt) : null,
          };
          const existing = await prisma.qualityReworkOrder.findUnique({ where: { reworkNumber: rwNum }, select: { id: true } });
          if (existing) {
            await prisma.qualityReworkOrder.update({ where: { id: existing.id }, data });
          } else {
            await prisma.qualityReworkOrder.create({
              data: { id: rw.id ? String(rw.id) : undefined, reworkNumber: rwNum, ...data },
            });
          }
        } catch (rwErr) {
          summary.warnings.push(`QualityReworkOrder ${rwNum}: ${rwErr instanceof Error ? rwErr.message : String(rwErr)}`);
        }
      }
    }
  } catch (err) {
    summary.warnings.push(`Quality sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 16. Sync SavedReportConfigs
  try {
    const reportConfigs: any[] = Array.isArray(inventoryPayload?.savedReportConfigs)
      ? inventoryPayload.savedReportConfigs
      : [];
    if (reportConfigs.length > 0 && typeof prisma.savedReportConfig?.upsert === 'function') {
      for (const cfg of reportConfigs) {
        const id = String(cfg?.id || '').trim();
        const name = String(cfg?.name || '').trim();
        if (!id || !name) continue;
        await prisma.savedReportConfig.upsert({
          where: { id },
          create: {
            id,
            name,
            reportType: String(cfg.reportType || 'CUSTOM'),
            selectedColumns: Array.isArray(cfg.selectedColumns) ? cfg.selectedColumns : [],
            groupBy: Array.isArray(cfg.groupBy) ? cfg.groupBy : [],
            filters: cfg.filters && typeof cfg.filters === 'object' ? cfg.filters : {},
            sortBy: cfg.sortBy ? String(cfg.sortBy) : null,
            sortOrder: cfg.sortOrder === 'desc' ? 'desc' : 'asc',
          },
          update: {
            name,
            reportType: String(cfg.reportType || 'CUSTOM'),
            selectedColumns: Array.isArray(cfg.selectedColumns) ? cfg.selectedColumns : [],
            groupBy: Array.isArray(cfg.groupBy) ? cfg.groupBy : [],
            filters: cfg.filters && typeof cfg.filters === 'object' ? cfg.filters : {},
            sortBy: cfg.sortBy ? String(cfg.sortBy) : null,
            sortOrder: cfg.sortOrder === 'desc' ? 'desc' : 'asc',
          },
        });
      }
    }
  } catch (err) {
    summary.warnings.push(`SavedReportConfig sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 17. Sync SystemSettings (Workspace Prefs, Planning Control & Planning Extensions)
  try {
    const sysSettings: any[] = Array.isArray(inventoryPayload?.systemSettings)
      ? inventoryPayload.systemSettings
      : [];
    if (sysSettings.length > 0 && typeof prisma.systemSetting?.upsert === 'function') {
      for (const s of sysSettings) {
        const key = String(s?.key || '').trim();
        if (!key || typeof s?.value !== 'string') continue;
        await prisma.systemSetting.upsert({
          where: { key },
          create: {
            key,
            value: s.value,
            category: String(s.category || 'GENERAL'),
            description: s.description ? String(s.description) : null,
          },
          update: {
            value: s.value,
            category: String(s.category || 'GENERAL'),
          },
        });
      }
    }
    if (typeof prisma.systemSetting?.upsert === 'function') {
      if (inventoryPayload?.partAliases && typeof inventoryPayload.partAliases === 'object' && !Array.isArray(inventoryPayload.partAliases)) {
        await prisma.systemSetting.upsert({
          where: { key: 'KPIMS_PART_ALIASES_V1' },
          create: {
            key: 'KPIMS_PART_ALIASES_V1',
            value: JSON.stringify(inventoryPayload.partAliases),
            category: 'MASTER_DATA',
            description: 'Shop-floor part aliases synced via snapshot',
          },
          update: {
            value: JSON.stringify(inventoryPayload.partAliases),
            category: 'MASTER_DATA',
          },
        });
      }
      if (
        Array.isArray(inventoryPayload?.cuttingPrograms) ||
        inventoryPayload?.cuttingSequenceMeta ||
        inventoryPayload?.partCuttingSpecs
      ) {
        const cuttingStatePayload = {
          cuttingPrograms: Array.isArray(inventoryPayload.cuttingPrograms) ? inventoryPayload.cuttingPrograms : [],
          partCuttingSpecs: inventoryPayload.partCuttingSpecs || {},
          cuttingSequenceMeta: inventoryPayload.cuttingSequenceMeta || { lastCuttingNumber: 405191, updatedAt: '' },
        };
        await prisma.systemSetting.upsert({
          where: { key: 'KPIMS_CUTTING_PROGRAMS_STATE_V1' },
          create: {
            key: 'KPIMS_CUTTING_PROGRAMS_STATE_V1',
            value: JSON.stringify(cuttingStatePayload),
            category: 'PRODUCTION',
            description: 'Cutting programs and sequence state synced via snapshot',
          },
          update: {
            value: JSON.stringify(cuttingStatePayload),
            category: 'PRODUCTION',
          },
        });
      }
    }
  } catch (err) {
    summary.warnings.push(`SystemSetting sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 18. Sync MasterCategories & MasterItems
  try {
    const masterCategories: any[] = Array.isArray(inventoryPayload?.masterCategories)
      ? inventoryPayload.masterCategories
      : [];
    if (
      masterCategories.length > 0 &&
      typeof prisma.masterCategory?.upsert === 'function' &&
      typeof prisma.masterItem?.upsert === 'function'
    ) {
      for (const cat of masterCategories) {
        const code = String(cat?.code || '').trim().toUpperCase();
        const name = String(cat?.name || code).trim();
        if (!code) continue;
        const dbCat = await prisma.masterCategory.upsert({
          where: { code },
          create: {
            code,
            name,
            description: cat.description ? String(cat.description) : null,
            isSystem: Boolean(cat.isSystem),
            isDeleted: Boolean(cat.isDeleted),
          },
          update: {
            name,
            description: cat.description ? String(cat.description) : null,
            isDeleted: Boolean(cat.isDeleted),
          },
          select: { id: true },
        });
        const items: any[] = Array.isArray(cat.items) ? cat.items : [];
        for (const it of items) {
          const itemCode = String(it?.code || '').trim().toUpperCase();
          const itemValue = String(it?.value || '').trim();
          if (!itemCode || !itemValue) continue;
          await prisma.masterItem.upsert({
            where: { categoryId_code: { categoryId: dbCat.id, code: itemCode } },
            create: {
              categoryId: dbCat.id,
              code: itemCode,
              value: itemValue,
              orderIndex: Number.isFinite(Number(it.orderIndex)) ? Math.round(Number(it.orderIndex)) : 0,
              isActive: it.isActive !== false,
              metadata: it.metadata ?? undefined,
              isDeleted: Boolean(it.isDeleted),
            },
            update: {
              value: itemValue,
              orderIndex: Number.isFinite(Number(it.orderIndex)) ? Math.round(Number(it.orderIndex)) : 0,
              isActive: it.isActive !== false,
              metadata: it.metadata ?? undefined,
              isDeleted: Boolean(it.isDeleted),
            },
          });
        }
      }
    }
  } catch (err) {
    summary.warnings.push(`MasterCategory sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 19. Sync Shop-Floor ProductionReports, Scraps, MachineAssignments & D3 ProductionLogs
  try {
    const wipExtras = (wipPayload || {}) as any;
    const rawAssignments: any[] = Array.isArray(wipExtras.machineAssignments) ? wipExtras.machineAssignments : [];
    const rawReports: any[] = Array.isArray(wipExtras.productionReports) ? wipExtras.productionReports : [];
    const rawWorkOrderLogs: any[] = Array.isArray(wipExtras.workOrderLogs) ? wipExtras.workOrderLogs : [];

    if ((rawAssignments.length > 0 || rawReports.length > 0) && typeof prisma.productionOperation?.findMany === 'function') {
      const [allShifts, allProdOps, allMachines, allDbMos, existingReportsAll] = await Promise.all([
        prisma.shift.findMany({ select: { id: true, code: true } }),
        prisma.productionOperation.findMany({
          select: { id: true, manufacturingOrderId: true, stepNumber: true, stepCode: true, plannedMachineId: true },
          orderBy: [{ stepNumber: 'asc' }],
        }),
        prisma.machine.findMany({ select: { id: true, code: true } }),
        prisma.manufacturingOrder.findMany({ select: { id: true, moNumber: true, partId: true } }),
        typeof prisma.productionReport?.findMany === 'function'
          ? prisma.productionReport.findMany({
              select: { id: true, reportNumber: true, wipIdempotencyKey: true },
            })
          : Promise.resolve([]),
      ]);

      for (const m of allDbMos) {
        const key = m.moNumber.trim().toUpperCase();
        if (!syncedMoByNumber.has(key)) syncedMoByNumber.set(key, m);
        if (!syncedMoBySnapshotId.has(m.id)) syncedMoBySnapshotId.set(m.id, m);
      }

      const shiftById = new Map(allShifts.map(s => [s.id, s.id]));
      const shiftByCode = new Map(allShifts.map(s => [s.code.trim().toUpperCase(), s.id]));
      const defaultShiftId = allShifts[0]?.id;

      const opById = new Map(allProdOps.map(o => [o.id, o]));
      const opByMoStep = new Map(allProdOps.map(o => [`${o.manufacturingOrderId}::${o.stepNumber}`, o]));
      const opByMoStepCode = new Map(
        allProdOps
          .filter(o => Boolean(o.stepCode))
          .map(o => [`${o.manufacturingOrderId}::${String(o.stepCode).trim().toUpperCase()}`, o])
      );
      const firstOpByMoId = new Map<string, (typeof allProdOps)[number]>();
      for (const o of allProdOps) {
        if (!firstOpByMoId.has(o.manufacturingOrderId)) {
          firstOpByMoId.set(o.manufacturingOrderId, o);
        }
      }

      const mById = new Map(allMachines.map(m => [m.id, m.id]));
      const mByCode = new Map(allMachines.map(m => [m.code.trim().toUpperCase(), m.id]));
      const defaultMachineId = allMachines[0]?.id || null;

      const resolveMoHit = (rec: any) =>
        (rec.moNumber && syncedMoByNumber.get(String(rec.moNumber).trim().toUpperCase())) ||
        (rec.manufacturingOrderId && syncedMoBySnapshotId.get(String(rec.manufacturingOrderId))) ||
        (rec.moId && syncedMoBySnapshotId.get(String(rec.moId))) ||
        undefined;

      const resolveOpObj = (rec: any, moHit?: { id: string }): (typeof allProdOps)[number] | null => {
        if (rec.productionOperationId) {
          const mapped = syncedOpBySnapshotId.get(String(rec.productionOperationId)) || String(rec.productionOperationId);
          const hit = opById.get(mapped);
          if (hit) return hit;
        }
        const resolvedMo = moHit || resolveMoHit(rec);
        if (resolvedMo) {
          if (rec.stepNumber != null && Number.isFinite(Number(rec.stepNumber))) {
            const byStep = opByMoStep.get(`${resolvedMo.id}::${Math.round(Number(rec.stepNumber))}`);
            if (byStep) return byStep;
          }
          if (rec.stepCode) {
            const byCode = opByMoStepCode.get(`${resolvedMo.id}::${String(rec.stepCode).trim().toUpperCase()}`);
            if (byCode) return byCode;
          }
          const firstOp = firstOpByMoId.get(resolvedMo.id);
          if (firstOp) return firstOp;
        }
        return null;
      };

      const resolveMachineRef = (rec: any, opObj?: (typeof allProdOps)[number] | null): string | null =>
        (rec.machineId && mById.get(String(rec.machineId))) ||
        (rec.machineCode && mByCode.get(String(rec.machineCode).trim().toUpperCase())) ||
        (opObj?.plannedMachineId && mById.get(opObj.plannedMachineId)) ||
        defaultMachineId;

      const resolveShiftRef = (rec: any): string | undefined =>
        (rec.shiftId && shiftById.get(String(rec.shiftId))) ||
        (rec.shiftCode && shiftByCode.get(String(rec.shiftCode).trim().toUpperCase())) ||
        defaultShiftId;

      const resolveDieRef = (rec: any): string | null => {
        if (rec.dieId && dieById.has(String(rec.dieId))) return dieById.get(String(rec.dieId))!.id;
        if (rec.dieCode) {
          const hit = dieByCodeUpper.get(String(rec.dieCode).trim().toUpperCase());
          if (hit) return hit.id;
        }
        return null;
      };

      for (const a of rawAssignments) {
        if (!a?.id) continue;
        const opObj = resolveOpObj(a);
        const productionOperationId = opObj?.id || null;
        const machineId = resolveMachineRef(a, opObj);
        const shiftId = resolveShiftRef(a);
        if (!machineId || !productionOperationId || !shiftId) continue;
        try {
          await prisma.machineAssignment.upsert({
            where: { id: String(a.id) },
            create: {
              id: String(a.id),
              machineId,
              productionOperationId,
              shiftId,
              assignedDate: parseDateSafe(a.assignedDate),
              status: a.status || 'SCHEDULED',
              notes: a.notes || null,
            },
            update: {
              machineId,
              productionOperationId,
              shiftId,
              assignedDate: parseDateSafe(a.assignedDate),
              status: a.status || 'SCHEDULED',
              notes: a.notes || null,
            },
          });
        } catch {
          // ignore duplicate/constraint error
        }
      }

      const VALID_DOC_STATUSES = new Set(['DRAFT', 'CONFIRMED', 'CANCELLED']);
      const VALID_POSTING_STATUSES = new Set(['UNPOSTED', 'POSTED', 'REVERSED']);
      const VALID_SCRAP_REASONS = new Set([
        'DIE_WEAR',
        'MATERIAL_DEFECT',
        'OPERATOR_ERROR',
        'SETUP_SCRAP',
        'WRINKLE_CRACK',
        'DIMENSIONAL_OUT',
        'BURR_DEFECT',
        'OTHER',
      ]);

      const repById = new Map(existingReportsAll.map(r => [r.id, r]));
      const repByNumber = new Map(
        existingReportsAll.map(r => [String(r.reportNumber || '').trim().toUpperCase(), r])
      );
      const repByIdempKey = new Map(
        existingReportsAll
          .filter(r => Boolean(r.wipIdempotencyKey))
          .map(r => [String(r.wipIdempotencyKey).trim(), r])
      );
      const syncedReportDbIdsThisRun = new Set<string>();

      for (const rep of rawReports) {
        if (!rep?.id) continue;
        const repId = String(rep.id).trim();
        const moHit = resolveMoHit(rep);
        const opObj = resolveOpObj(rep, moHit);
        const productionOperationId = opObj?.id || null;
        const machineId = resolveMachineRef(rep, opObj);
        const shiftId = resolveShiftRef(rep);
        if (!moHit || !productionOperationId || !machineId || !shiftId) {
          summary.warnings.push(
            `ProductionReport ${rep.reportNumber || repId}: ارجاع ناقص (${!moHit ? 'MO' : !productionOperationId ? 'Operation' : !machineId ? 'Machine' : 'Shift'})`
          );
          continue;
        }
        try {
          const resolvedDieId = resolveDieRef(rep);
          const rawRepNumber = rep.reportNumber
            ? String(rep.reportNumber).trim()
            : `PR-SYNC-${repId.slice(0, 12)}`;
          const rawIdempKey =
            rep.wipIdempotencyKey && String(rep.wipIdempotencyKey).trim()
              ? String(rep.wipIdempotencyKey).trim()
              : null;

          const docStatusRaw = String(rep.documentStatus || 'CONFIRMED').trim().toUpperCase();
          const documentStatus = (VALID_DOC_STATUSES.has(docStatusRaw) ? docStatusRaw : 'CONFIRMED') as any;
          const postStatusRaw = String(rep.postingStatus || 'POSTED').trim().toUpperCase();
          const postingStatus = (VALID_POSTING_STATUSES.has(postStatusRaw) ? postStatusRaw : 'POSTED') as any;

          const existingById = repById.get(repId);
          const existingByNum = repByNumber.get(rawRepNumber.toUpperCase());
          const existingByIdemp = rawIdempKey ? repByIdempKey.get(rawIdempKey) : undefined;

          // Match existing report by id, or by unique reportNumber / wipIdempotencyKey if not already claimed by a different snapshot row
          const matchedExisting =
            existingById ||
            (existingByNum && !syncedReportDbIdsThisRun.has(existingByNum.id) ? existingByNum : undefined) ||
            (existingByIdemp && !syncedReportDbIdsThisRun.has(existingByIdemp.id) ? existingByIdemp : undefined);

          const baseFields = {
            manufacturingOrderId: moHit.id,
            productionOperationId,
            machineId,
            dieId: resolvedDieId,
            shiftId,
            reportDate: parseDateSafe(rep.reportDate),
            strokeCounterStart: rep.strokeCounterStart ?? null,
            strokeCounterEnd: rep.strokeCounterEnd ?? null,
            goodQuantity: toDec(rep.goodQuantity ?? 0),
            scrapQuantity: toDec(rep.scrapQuantity ?? 0),
            reworkQuantity: toDec(rep.reworkQuantity ?? 0),
            rejectedQuantity: toDec(rep.rejectedQuantity ?? 0),
            scrapReasonText: rep.scrapReasonText || null,
            runTimeMinutes: Number.isFinite(Number(rep.runTimeMinutes)) ? Math.round(Number(rep.runTimeMinutes)) : 0,
            downtimeMinutes: Number.isFinite(Number(rep.downtimeMinutes)) ? Math.round(Number(rep.downtimeMinutes)) : 0,
            downtimeReason: rep.downtimeReason || null,
            documentStatus,
            postingStatus,
            notes: rep.notes || null,
          };

          let savedReportId: string;
          if (matchedExisting) {
            await prisma.productionReport.update({
              where: { id: matchedExisting.id },
              data: baseFields,
            });
            savedReportId = matchedExisting.id;
          } else {
            // Avoid P2002 collision if a distinct snapshot row shares reportNumber or wipIdempotencyKey with another row
            let safeRepNumber = rawRepNumber;
            if (repByNumber.has(safeRepNumber.toUpperCase())) {
              safeRepNumber = `${rawRepNumber}-S${repId.slice(-6).toUpperCase()}`;
            }
            const safeIdempKey = rawIdempKey && !repByIdempKey.has(rawIdempKey) ? rawIdempKey : null;
            const createdRep = await prisma.productionReport.create({
              data: {
                id: repId,
                reportNumber: safeRepNumber,
                wipIdempotencyKey: safeIdempKey,
                ...baseFields,
              },
              select: { id: true, reportNumber: true, wipIdempotencyKey: true },
            });
            savedReportId = createdRep.id;
            repById.set(createdRep.id, createdRep);
            repByNumber.set(createdRep.reportNumber.trim().toUpperCase(), createdRep);
            if (createdRep.wipIdempotencyKey) {
              repByIdempKey.set(createdRep.wipIdempotencyKey.trim(), createdRep);
            }
          }
          syncedReportDbIdsThisRun.add(savedReportId);

          const scraps: any[] = Array.isArray(rep.scraps) ? rep.scraps : [];
          for (const sc of scraps) {
            if (!sc?.id) continue;
            try {
              const reasonRaw = String(sc.scrapReason || 'OTHER').trim().toUpperCase();
              const scrapReason = (VALID_SCRAP_REASONS.has(reasonRaw) ? reasonRaw : 'OTHER') as any;
              await prisma.productionScrap.upsert({
                where: { id: String(sc.id) },
                create: {
                  id: String(sc.id),
                  productionReportId: savedReportId,
                  productionOperationId,
                  scrapReason,
                  quantity: toDec(sc.quantity ?? 0),
                  weightKg: toDec(sc.weightKg ?? 0),
                  isRecoverable: Boolean(sc.isRecoverable),
                  notes: sc.notes || null,
                },
                update: {},
              });
            } catch {
              // ignore individual duplicate scrap entry without affecting the parent report
            }
          }
        } catch (repErr) {
          summary.warnings.push(
            `ProductionReport ${rep.reportNumber || repId}: ${repErr instanceof Error ? repErr.message : String(repErr)}`
          );
        }
      }
    }

    if (
      rawWorkOrderLogs.length > 0 &&
      typeof prisma.productionLog?.upsert === 'function' &&
      typeof prisma.workOrder?.findUnique === 'function' &&
      typeof prisma.routingOperation?.findUnique === 'function'
    ) {
      for (const wlog of rawWorkOrderLogs) {
        if (!wlog?.id || !wlog?.workOrderId || !wlog?.operationId) continue;
        try {
          const [wo, rop] = await Promise.all([
            prisma.workOrder.findUnique({ where: { id: String(wlog.workOrderId) }, select: { id: true } }),
            prisma.routingOperation.findUnique({ where: { id: String(wlog.operationId) }, select: { id: true } }),
          ]);
          if (!wo || !rop) continue;
          await prisma.productionLog.upsert({
            where: { id: String(wlog.id) },
            create: {
              id: String(wlog.id),
              workOrderId: wo.id,
              operationId: rop.id,
              goodQuantity: toDec(wlog.goodQuantity ?? 0),
              scrapQuantity: toDec(wlog.scrapQuantity ?? 0),
              operatorId: wlog.operatorId || null,
              isApproved: Boolean(wlog.isApproved),
              approvedBy: wlog.approvedBy || null,
              approvedAt: wlog.approvedAt ? parseDateSafe(wlog.approvedAt) : null,
              logDate: parseDateSafe(wlog.logDate),
              shiftName: wlog.shiftName || null,
              notes: wlog.notes || null,
            },
            update: {
              goodQuantity: toDec(wlog.goodQuantity ?? 0),
              scrapQuantity: toDec(wlog.scrapQuantity ?? 0),
              isApproved: Boolean(wlog.isApproved),
              notes: wlog.notes || null,
            },
          });
        } catch {
          // ignore
        }
      }
    }
  } catch (err) {
    summary.warnings.push(`Shop-floor reports/logs sync warning: ${err instanceof Error ? err.message : String(err)}`);
  }

  emitProgress('done', 'همگام‌سازی جداول رابطه‌ای تکمیل شد.', 1);
  return summary;
}
