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
  Prisma,
  type PrismaClient,
} from '@prisma/client';
import {
  upsertBomInDb,
  upsertMasterOperationInDb,
  upsertRoutingInDb,
} from './engineeringMasterDataService';
import { runSnapshotToRelationalBackfill } from '../backfill/snapshotBackfillService';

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
  return ContractStatus.ACTIVE;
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

/**
 * Synchronizes a snapshot bundle (`inventoryPayload` + `wipPayload`) into
 * PostgreSQL relational tables idempotently.
 */
export async function syncSnapshotBundleToRelationalPostgres(
  prisma: PrismaClient,
  inventoryPayload: Record<string, any>,
  wipPayload: Record<string, any> = {}
): Promise<RelationalSyncSummary> {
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
    backfillInserts: 0,
    skippedOrphans: [],
    warnings: [],
  };

  if (!inventoryPayload || typeof inventoryPayload !== 'object') {
    return summary;
  }

  // 1. Units of Measure
  const units: any[] = Array.isArray(inventoryPayload.units) ? inventoryPayload.units : [];
  for (const u of units) {
    const code = String(u.symbol || u.code || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.unitOfMeasure.findFirst({ where: { code } });
      if (!existing) {
        await prisma.unitOfMeasure.create({
          data: {
            id: u.id ? String(u.id) : `UNIT-${code}`,
            code,
            name: String(u.title || u.name || code),
            symbol: code.toLowerCase(),
            isBase: Boolean(u.isBaseUnit),
            active: true,
          },
        });
      }
      summary.unitsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Unit ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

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
    if (materialByGradeUpper.has(gradeUpper) || materialByGradeUpper.has(code)) {
      summary.materialsSynced += 1;
      continue;
    }
    try {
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
          active: true,
        },
      });
      materialByGradeUpper.set(gradeUpper, created);
      materialByGradeUpper.set(code, created);
      summary.materialsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Material ${grade}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 3. Warehouses
  const warehouses: any[] = Array.isArray(inventoryPayload.warehouses) ? inventoryPayload.warehouses : [];
  for (const w of warehouses) {
    const code = String(w.code || w.id || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.warehouse.findFirst({ where: { code } });
      if (!existing) {
        await prisma.warehouse.create({
          data: {
            id: w.id ? String(w.id) : undefined,
            code,
            name: String(w.name || code),
            type: inferWarehouseType(w.type, code),
            location: w.location ? String(w.location) : null,
            active: w.active !== undefined ? Boolean(w.active) : true,
          },
        });
      }
      summary.warehousesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Warehouse ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 4. Customers
  const customers: any[] = Array.isArray(inventoryPayload.customers) ? inventoryPayload.customers : [];
  const existingCustomers = await prisma.customer.findMany();
  const customerByCodeUpper = new Map(existingCustomers.map(c => [c.code.trim().toUpperCase(), c]));
  const customerById = new Map(existingCustomers.map(c => [c.id, c]));

  for (const cu of customers) {
    const code = String(cu.code || cu.id || '').trim().toUpperCase();
    if (!code) continue;
    if (customerByCodeUpper.has(code) || (cu.id && customerById.has(String(cu.id)))) {
      summary.customersSynced += 1;
      continue;
    }
    try {
      const created = await prisma.customer.create({
        data: {
          id: cu.id ? String(cu.id) : undefined,
          code,
          name: String(cu.name || code),
          phone: cu.phone ? String(cu.phone) : null,
          active: true,
        },
      });
      customerByCodeUpper.set(code, created);
      customerById.set(created.id, created);
      summary.customersSynced += 1;
    } catch (err) {
      summary.warnings.push(`Customer ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 5. Shifts
  const shifts: any[] = Array.isArray(inventoryPayload.shifts) ? inventoryPayload.shifts : [];
  for (const s of shifts) {
    const code = String(s.code || s.id || '').trim().toUpperCase();
    if (!code) continue;
    try {
      const existing = await prisma.shift.findFirst({ where: { code } });
      if (!existing) {
        await prisma.shift.create({
          data: {
            id: s.id ? String(s.id) : undefined,
            code,
            name: String(s.name || code),
            startTime: String(s.startTime || '07:00'),
            endTime: String(s.endTime || '15:00'),
            effectiveMinutes: Number.isFinite(Number(s.effectiveMinutes))
              ? Math.round(Number(s.effectiveMinutes))
              : 450,
            active: s.active !== undefined ? Boolean(s.active) : true,
          },
        });
      }
      summary.shiftsSynced += 1;
    } catch (err) {
      summary.warnings.push(`Shift ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Load authoritative existing parts from PostgreSQL (never resurrect deleted legacy ECU parts)
  const dbParts = await prisma.part.findMany({ where: { active: true } });
  const dbPartById = new Map(dbParts.map(p => [p.id, p]));
  const dbPartByCodeUpper = new Map(dbParts.map(p => [p.partNumber.trim().toUpperCase(), p]));

  const resolveExistingDbPart = (partId?: string, partCode?: string) => {
    const codeUpper = String(partCode || '').trim().toUpperCase();
    if (codeUpper && dbPartByCodeUpper.has(codeUpper)) return dbPartByCodeUpper.get(codeUpper);
    const idTrim = String(partId || '').trim();
    if (idTrim && dbPartById.has(idTrim)) return dbPartById.get(idTrim);
    return null;
  };

  // 6. Standard Operations
  const operations: any[] = Array.isArray(inventoryPayload.operations) ? inventoryPayload.operations : [];
  for (const op of operations) {
    if (!op?.code || !op?.name) continue;
    try {
      await upsertMasterOperationInDb(op, op.id ? String(op.id) : undefined, prisma);
      summary.operationsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `Operation ${op.code}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 7. Machines
  const machines: any[] = Array.isArray(inventoryPayload.machines) ? inventoryPayload.machines : [];
  const existingMachines = await prisma.machine.findMany();
  const machineByCodeUpper = new Map(existingMachines.map(m => [m.code.trim().toUpperCase(), m]));
  const machineById = new Map(existingMachines.map(m => [m.id, m]));

  for (const m of machines) {
    const code = String(m.code || m.id || '').trim().toUpperCase();
    if (!code) continue;
    if (machineByCodeUpper.has(code) || (m.id && machineById.has(String(m.id)))) {
      summary.machinesSynced += 1;
      continue;
    }
    try {
      const tonnage =
        m.tonnage !== undefined && m.tonnage !== null && Number.isFinite(Number(m.tonnage))
          ? toDec(m.tonnage)
          : null;
      const created = await prisma.machine.create({
        data: {
          id: m.id ? String(m.id) : undefined,
          code,
          name: String(m.name || code),
          machineType: mapMachineType(m),
          tonnageCapacity: tonnage,
          hallLocation: String(m.location || 'سالن پرس'),
          status: mapMachineStatus(m.status),
          active: true,
        },
      });
      machineByCodeUpper.set(code, created);
      machineById.set(created.id, created);
      summary.machinesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Machine ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 8. Dies (skip orphan legacy dies whose part no longer exists in DB)
  const dies: any[] = Array.isArray(inventoryPayload.dies) ? inventoryPayload.dies : [];
  const existingDies = await prisma.die.findMany();
  const dieByCodeUpper = new Map(existingDies.map(d => [d.code.trim().toUpperCase(), d]));
  const dieById = new Map(existingDies.map(d => [d.id, d]));

  for (const d of dies) {
    const code = String(d.code || d.id || '').trim().toUpperCase();
    if (!code) continue;
    if (dieByCodeUpper.has(code) || (d.id && dieById.has(String(d.id)))) {
      summary.diesSynced += 1;
      continue;
    }
    const part = resolveExistingDbPart(d.partId, d.partCode);
    if (!part) {
      summary.skippedOrphans.push(`Die ${code} (missing part ${d.partCode || d.partId})`);
      continue;
    }
    try {
      const created = await prisma.die.create({
        data: {
          id: d.id ? String(d.id) : undefined,
          code,
          name: String(d.name || code),
          partId: part.id,
          dieType: mapDieType(d),
          tonnageRequired: toDec(d.requiredTonnage ?? d.tonnageRequired ?? 0),
          totalStrokeTarget: Number.isFinite(Number(d.strokeLifeTarget))
            ? Math.round(Number(d.strokeLifeTarget))
            : 200000,
          currentStrokes: Number.isFinite(Number(d.currentStrokes))
            ? Math.round(Number(d.currentStrokes))
            : 0,
          status: mapDieStatus(d.status),
          storageLocation: d.location ? String(d.location) : null,
          active: true,
        },
      });
      dieByCodeUpper.set(code, created);
      dieById.set(created.id, created);
      summary.diesSynced += 1;
    } catch (err) {
      summary.warnings.push(`Die ${code}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 9. Part Routes & Route Operations (only for parts existing in DB)
  const routings: any[] = Array.isArray(inventoryPayload.routings) ? inventoryPayload.routings : [];
  for (const rtg of routings) {
    const part = resolveExistingDbPart(rtg.partId, rtg.partCode);
    if (!part) {
      summary.skippedOrphans.push(
        `Routing ${rtg.id || rtg.partCode} (missing part ${rtg.partCode || rtg.partId})`
      );
      continue;
    }
    if (!Array.isArray(rtg.operations) || rtg.operations.length === 0) continue;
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

  // 10. Advanced Multi-Level BOMs -> PostgreSQL `boms` + `bom_items` (only when assembly & all components exist in DB)
  const advancedBoms: any[] = Array.isArray(inventoryPayload.advancedBoms)
    ? inventoryPayload.advancedBoms
    : [];
  for (const bom of advancedBoms) {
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

  // 11. Material Contracts & Commercial Lines
  const existingContracts = await prisma.materialContract.findMany();
  const contractByNumber = new Map(existingContracts.map(c => [c.contractNumber.trim(), c]));
  const contractById = new Map(existingContracts.map(c => [c.id, c]));

  for (const c of contracts) {
    const contractNumber = String(c.contractNumber || c.id || '').trim();
    if (!contractNumber) continue;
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

      if (!dbContract) {
        dbContract = await prisma.materialContract.create({
          data: {
            id: c.id ? String(c.id) : undefined,
            contractNumber,
            supplierCustomerId: cust.id,
            title: String(c.title || contractNumber),
            materialId: mat.id,
            thicknessMm:
              c.thicknessMm !== undefined && c.thicknessMm !== null && Number.isFinite(Number(c.thicknessMm))
                ? toDec(c.thicknessMm)
                : null,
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
        await prisma.materialContract.update({
          where: { id: dbContract.id },
          data: {
            title: String(c.title || dbContract.title),
            materialId: mat.id,
            totalAllocatedWeightKg: toDec(c.allocatedWeightKg ?? c.totalAllocatedWeightKg ?? dbContract.totalAllocatedWeightKg),
            receivedWeightKg: toDec(c.totalReceivedKg ?? c.receivedWeightKg ?? dbContract.receivedWeightKg),
            status: mapContractStatus(c.status),
            notes: c.notes !== undefined ? (c.notes ? String(c.notes) : null) : dbContract.notes,
          },
        });
      }

      // Sync commercial lines if present
      const commercialLines: any[] = Array.isArray(c.commercialLines) ? c.commercialLines : [];
      for (let idx = 0; idx < commercialLines.length; idx++) {
        const cl = commercialLines[idx];
        const clPart = resolveExistingDbPart(cl.partId, cl.partCode);
        if (!clPart) continue;
        const clId = String(cl.id || `${dbContract.id}-${clPart.partNumber}-${idx}`);
        const existingLine = await prisma.contractCommercialLine.findFirst({ where: { id: clId } });
        if (!existingLine) {
          await prisma.contractCommercialLine.create({
            data: {
              id: clId,
              contractId: dbContract.id,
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
            },
          });
        }
      }

      summary.contractsSynced += 1;
    } catch (err) {
      summary.warnings.push(
        `Contract ${contractNumber}: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // 12. Transactional entities (physicalCoils, customerOrders, MOs, inventoryDocuments, reservations)
  const hasTransactionalEntities =
    (Array.isArray(inventoryPayload.physicalCoils) && inventoryPayload.physicalCoils.length > 0) ||
    (Array.isArray(inventoryPayload.customerOrders) && inventoryPayload.customerOrders.length > 0) ||
    (Array.isArray(inventoryPayload.inventoryDocuments) && inventoryPayload.inventoryDocuments.length > 0) ||
    (Array.isArray(inventoryPayload.reservations) && inventoryPayload.reservations.length > 0) ||
    (Array.isArray(wipPayload?.manufacturingOrders) && wipPayload.manufacturingOrders.length > 0);

  if (hasTransactionalEntities) {
    try {
      // Filter out orphan legacy dies/routings from the copy passed to backfill so transactional backfill succeeds cleanly
      const sanitizedInvPayload = {
        ...inventoryPayload,
        dies: dies.filter(d => Boolean(resolveExistingDbPart(d.partId, d.partCode))),
        routings: routings.filter(r => Boolean(resolveExistingDbPart(r.partId, r.partCode))),
      };
      const report = await runSnapshotToRelationalBackfill(
        prisma,
        {
          inventoryPayload: sanitizedInvPayload,
          wipPayload: wipPayload || {},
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

  return summary;
}
