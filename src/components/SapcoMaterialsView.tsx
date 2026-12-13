import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Layers,
  Plus,
  Scale,
  Search,
  CheckCircle2,
  Download,
  Trash2,
  Settings,
  GitBranch,
  Compass,
  Tag,
  FileCheck2,
  RefreshCw,
  ArrowUpLeft,
  Info,
} from 'lucide-react';
import {
  SapcoCoilReceipt,
  Part,
  PhysicalCoil,
  InventoryDocument,
} from '../types/inventory';
import {
  formatWeightKg,
  toPersianDigits,
  exportToCsv,
} from '../utils/formatters';
import { InventoryModuleSkeleton } from './ui/Skeleton';
import { SearchableSelect } from './common/SearchableSelect';
import { formatToJalali } from '../utils/jalali';
import { useErpRouter } from '../context/RouterContext';
import { InlinePageGuideButton } from './common/PageGuideSystem';
import { ClearFiltersButton } from './common/ClearFiltersButton';
import {
  FioriDynamicPage,
  FioriKpiStrip,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
} from './fiori/ui';

interface SapcoMaterialsViewProps {
  coils: SapcoCoilReceipt[];
  parts: Part[];
  onRefresh: () => Promise<void>;
  loading: boolean;
  coilsError?: string | null;
  initialSearchQuery?: string;
  onNavigateToDashboardOrder?: () => void;
  embedded?: boolean;
}

interface VerifiedCoilIssueLink {
  id: string;
  documentNumber: string;
  movementType: string;
  moCode: string | null;
  contractNumber: string | null;
  partCode: string;
  partName: string;
  quantityKg: number;
  documentDate: string;
  targetWarehouseName?: string;
}

interface VerifiedContractAllocation {
  contractId: string;
  contractNumber: string;
  allocatedWeightKg: number;
  ownership?: string;
}

interface VerifiedSapcoCoilRow extends SapcoCoilReceipt {
  verifiedHeatNumber: string | null;
  verifiedRemainingWeightKg: number;
  verifiedConsumedWeightKg: number;
  warehouseName?: string;
  warehouseLocationCode?: string;
  ownership?: string;
  physicalStatus?: string;
  contractAllocations: VerifiedContractAllocation[];
  verifiedIssueLinks: VerifiedCoilIssueLink[];
}

type FetchStatus = 'loading' | 'loaded' | 'error';

const normalizeCode = (value?: string | null): string =>
  String(value || '').trim().toUpperCase();

const cleanOptionalText = (value?: string | null): string | null => {
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed === '—' || trimmed === '-') return null;
  return trimmed;
};

export type SapcoCoilMatchReason =
  | 'MATCHED_BY_EXPLICIT_COIL_ID'
  | 'MATCHED_BY_LOT_COIL_IDENTIFIER'
  | 'REJECTED_EXPLICIT_ID_CONFLICT'
  | 'REJECTED_CONTRADICTORY_EXPLICIT_IDS'
  | 'REJECTED_KNOWN_OTHER_COIL_LOT'
  | 'UNVERIFIED_UNKNOWN_LOT_NUMBER'
  | 'UNVERIFIED_NO_COIL_IDENTIFIER';

export interface SapcoCoilIssueMatchInput {
  /** PhysicalCoil record identifier (PhysicalCoil.id) */
  physicalCoilId?: string | null;
  /** Warehouse coil code (PhysicalCoil.coilId or SAPCO coil record code) */
  coilId?: string | null;
  /** Coil packing / serial number (PhysicalCoil.coilPackNumber or SapcoCoilReceipt.coilNumber) */
  coilPackNumber?: string | null;
  /** Alias for coilPackNumber from SapcoCoilReceipt.coilNumber */
  coilSerial?: string | null;
  /** Optional matched PhysicalCoil record from /api/inventory/coils */
  matchedPhysical?: Pick<PhysicalCoil, 'id' | 'coilId' | 'coilPackNumber'> | null;
  /** Verified heat number of the target coil */
  verifiedHeatNumber?: string | null;
  /** Material / part code of the target coil */
  partCode?: string | null;

  /** Explicit PhysicalCoil record ID on the issue document line (line.physicalCoilId) */
  linePhysicalCoilId?: string | null;
  /** Explicit warehouse coil code on the issue document line (line.coilId) */
  lineCoilId?: string | null;
  /** Explicit coil packing number on the issue document line (line.coilPackNumber) */
  lineCoilPackNumber?: string | null;
  /** Lot number on the issue document line (line.lotNumber — may be MaterialLot.lotNumber or coil identifier) */
  lineLotNumber?: string | null;
  /** Heat number on the issue document line (line.heatNumber) */
  lineHeatNumber?: string | null;
  /** Part code on the issue document line (line.partCode) */
  linePartCode?: string | null;

  /** Optional known identifiers (physicalCoilId / coilId / coilPackNumber) belonging to other coils */
  knownOtherCoilIdentifiers?: Iterable<string> | null;
}

export interface SapcoCoilIssueMatchResult {
  matched: boolean;
  matchedByExplicitId: boolean;
  matchedByPhysicalCoilId: boolean;
  matchedByCoilId: boolean;
  matchedByCoilPackNumber: boolean;
  matchedByLotNumber: boolean;
  matchedByCoilSerial: boolean;
  matchedByHeatAndPart: boolean;
  hasExplicitConflict: boolean;
  hasContradictoryExplicitIds: boolean;
  reason: SapcoCoilMatchReason;
}

const collectNormalizedSet = (values: Array<string | null | undefined>): Set<string> => {
  const set = new Set<string>();
  for (const val of values) {
    const norm = normalizeCode(val);
    if (norm) set.add(norm);
  }
  return set;
};

/**
 * Pure, deterministic matching rule for linking a POSTED 261 issue document line
 * to a SAPCO coil:
 *
 * A) Explicit Identifiers (checked strictly within their own semantic domain):
 *    - `line.physicalCoilId` <-> `PhysicalCoil.id` (`physicalCoilId`, `matchedPhysical.id`)
 *    - `line.coilId`         <-> Warehouse coil code (`coilId`, `matchedPhysical.coilId`)
 *    - `line.coilPackNumber` <-> Coil packing number (`coilPackNumber`, `coilSerial`, `matchedPhysical.coilPackNumber`)
 *    1. If >= 1 explicit identifier matches its counterpart and 0 explicit identifiers conflict,
 *       coil identity is verified (even if `line.lotNumber` holds a different `MaterialLot.lotNumber`).
 *    2. If any explicit identifier points to another coil, reject immediately (heat/part never overrides).
 *    3. If present explicit identifiers contradict each other (one matches, another conflicts),
 *       reject as contradictory/invalid data.
 *    4. Identifiers of different semantic meanings/types are never cross-compared.
 *
 * B) `line.lotNumber` Interpretation (when no explicit identifiers are present on the line):
 *    - Can verify coil identity ONLY when it matches a valid coil identifier (`coilId` or `coilPackNumber`)
 *      of the target coil.
 *    - If it matches a known identifier of another coil, reject (`REJECTED_KNOWN_OTHER_COIL_LOT`).
 *    - If it is an unknown/uninterpretable value (e.g., general `MaterialLot.lotNumber`), do NOT guess
 *      from heat number and part code; return unverified (`UNVERIFIED_UNKNOWN_LOT_NUMBER`).
 *    - Definitive rule: No genealogy relationship is ever constructed solely from heat number or part code similarity.
 */
export function evaluateSapcoCoilIssueLineMatch(
  input: SapcoCoilIssueMatchInput
): SapcoCoilIssueMatchResult {
  // 1. Target identifiers partitioned strictly by semantic type
  const targetPhysicalCoilIds = collectNormalizedSet([
    input.physicalCoilId,
    input.matchedPhysical?.id,
  ]);
  const targetCoilIds = collectNormalizedSet([
    input.coilId,
    input.matchedPhysical?.coilId,
  ]);
  const targetCoilPackNumbers = collectNormalizedSet([
    input.coilPackNumber,
    input.coilSerial,
    input.matchedPhysical?.coilPackNumber,
  ]);

  // 2. Line explicit identifiers normalized
  const linePhysicalCoilIdNorm = normalizeCode(input.linePhysicalCoilId);
  const lineCoilIdNorm = normalizeCode(input.lineCoilId);
  const lineCoilPackNumberNorm = normalizeCode(input.lineCoilPackNumber);

  const hasLinePhysicalCoilId = Boolean(linePhysicalCoilIdNorm);
  const hasLineCoilId = Boolean(lineCoilIdNorm);
  const hasLineCoilPackNumber = Boolean(lineCoilPackNumberNorm);
  const hasAnyExplicitLineId =
    hasLinePhysicalCoilId || hasLineCoilId || hasLineCoilPackNumber;

  // Evaluate each explicit identifier strictly against its own semantic counterpart
  const matchedByPhysicalCoilId =
    hasLinePhysicalCoilId && targetPhysicalCoilIds.has(linePhysicalCoilIdNorm);
  const conflictedPhysicalCoilId =
    hasLinePhysicalCoilId && !matchedByPhysicalCoilId;

  const matchedByCoilId =
    hasLineCoilId && targetCoilIds.has(lineCoilIdNorm);
  const conflictedCoilId =
    hasLineCoilId && !matchedByCoilId;

  const matchedByCoilPackNumber =
    hasLineCoilPackNumber && targetCoilPackNumbers.has(lineCoilPackNumberNorm);
  const conflictedCoilPackNumber =
    hasLineCoilPackNumber && !matchedByCoilPackNumber;

  const hasAnyExplicitMatch =
    matchedByPhysicalCoilId || matchedByCoilId || matchedByCoilPackNumber;
  const hasAnyExplicitConflict =
    conflictedPhysicalCoilId || conflictedCoilId || conflictedCoilPackNumber;

  if (hasAnyExplicitLineId) {
    if (hasAnyExplicitMatch && hasAnyExplicitConflict) {
      return {
        matched: false,
        matchedByExplicitId: false,
        matchedByPhysicalCoilId: false,
        matchedByCoilId: false,
        matchedByCoilPackNumber: false,
        matchedByLotNumber: false,
        matchedByCoilSerial: false,
        matchedByHeatAndPart: false,
        hasExplicitConflict: true,
        hasContradictoryExplicitIds: true,
        reason: 'REJECTED_CONTRADICTORY_EXPLICIT_IDS',
      };
    }

    if (hasAnyExplicitConflict) {
      return {
        matched: false,
        matchedByExplicitId: false,
        matchedByPhysicalCoilId: false,
        matchedByCoilId: false,
        matchedByCoilPackNumber: false,
        matchedByLotNumber: false,
        matchedByCoilSerial: false,
        matchedByHeatAndPart: false,
        hasExplicitConflict: true,
        hasContradictoryExplicitIds: false,
        reason: 'REJECTED_EXPLICIT_ID_CONFLICT',
      };
    }

    // At least one explicit identifier matched and none conflicted
    return {
      matched: true,
      matchedByExplicitId: true,
      matchedByPhysicalCoilId,
      matchedByCoilId,
      matchedByCoilPackNumber,
      matchedByLotNumber: false,
      matchedByCoilSerial: true,
      matchedByHeatAndPart: false,
      hasExplicitConflict: false,
      hasContradictoryExplicitIds: false,
      reason: 'MATCHED_BY_EXPLICIT_COIL_ID',
    };
  }

  // 3. No explicit identifiers on line -> evaluate line.lotNumber without speculative heat/part attribution
  const lineLotNorm = normalizeCode(input.lineLotNumber);
  if (!lineLotNorm) {
    return {
      matched: false,
      matchedByExplicitId: false,
      matchedByPhysicalCoilId: false,
      matchedByCoilId: false,
      matchedByCoilPackNumber: false,
      matchedByLotNumber: false,
      matchedByCoilSerial: false,
      matchedByHeatAndPart: false,
      hasExplicitConflict: false,
      hasContradictoryExplicitIds: false,
      reason: 'UNVERIFIED_NO_COIL_IDENTIFIER',
    };
  }

  // Valid coil identifiers that a legacy/general issue line lotNumber can legitimately hold
  const validTargetLotCoilIdentifiers = new Set<string>([
    ...targetCoilIds,
    ...targetCoilPackNumbers,
  ]);

  if (validTargetLotCoilIdentifiers.has(lineLotNorm)) {
    return {
      matched: true,
      matchedByExplicitId: false,
      matchedByPhysicalCoilId: false,
      matchedByCoilId: false,
      matchedByCoilPackNumber: false,
      matchedByLotNumber: true,
      matchedByCoilSerial: true,
      matchedByHeatAndPart: false,
      hasExplicitConflict: false,
      hasContradictoryExplicitIds: false,
      reason: 'MATCHED_BY_LOT_COIL_IDENTIFIER',
    };
  }

  // Check if line.lotNumber matches a known identifier of another coil
  const allTargetIdentifiers = new Set<string>([
    ...targetPhysicalCoilIds,
    ...targetCoilIds,
    ...targetCoilPackNumbers,
  ]);
  const knownOtherSet = new Set<string>();
  if (input.knownOtherCoilIdentifiers) {
    for (const rawId of input.knownOtherCoilIdentifiers) {
      const norm = normalizeCode(rawId);
      if (norm && !allTargetIdentifiers.has(norm)) {
        knownOtherSet.add(norm);
      }
    }
  }

  if (knownOtherSet.has(lineLotNorm)) {
    return {
      matched: false,
      matchedByExplicitId: false,
      matchedByPhysicalCoilId: false,
      matchedByCoilId: false,
      matchedByCoilPackNumber: false,
      matchedByLotNumber: false,
      matchedByCoilSerial: false,
      matchedByHeatAndPart: false,
      hasExplicitConflict: false,
      hasContradictoryExplicitIds: false,
      reason: 'REJECTED_KNOWN_OTHER_COIL_LOT',
    };
  }

  return {
    matched: false,
    matchedByExplicitId: false,
    matchedByPhysicalCoilId: false,
    matchedByCoilId: false,
    matchedByCoilPackNumber: false,
    matchedByLotNumber: false,
    matchedByCoilSerial: false,
    matchedByHeatAndPart: false,
    hasExplicitConflict: false,
    hasContradictoryExplicitIds: false,
    reason: 'UNVERIFIED_UNKNOWN_LOT_NUMBER',
  };
}

export const SapcoMaterialsView: React.FC<SapcoMaterialsViewProps> = ({
  coils,
  parts,
  onRefresh,
  loading,
  coilsError = null,
  initialSearchQuery,
  embedded = false,
}) => {
  const { traceDocument } = useErpRouter();
  const [searchTerm, setSearchTerm] = useState(initialSearchQuery || '');
  const [gradeFilter, setGradeFilter] = useState('ALL');
  const [showModal, setShowModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastNotice, setToastNotice] = useState<{
    title: string;
    detail: string;
  } | null>(null);

  useEffect(() => {
    if (initialSearchQuery !== undefined) {
      setSearchTerm(initialSearchQuery);
    }
  }, [initialSearchQuery]);

  // Verified traceability data from backend (coils list comes from parent `coils` prop to avoid duplicate GET /api/sapco/coils)
  const [physicalCoils, setPhysicalCoils] = useState<PhysicalCoil[]>([]);
  const [postedIssueDocs, setPostedIssueDocs] = useState<InventoryDocument[]>([]);
  const [traceabilityStatus, setTraceabilityStatus] = useState<FetchStatus>('loading');
  const [traceabilityError, setTraceabilityError] = useState<string | null>(null);

  // Dynamic Steel Grades Management
  const [materialGradesList, setMaterialGradesList] = useState<
    Array<{ code: string; name: string; standard?: string; yieldStrengthMpa?: number }>
  >([
    { code: 'DC01A', name: 'DC01A (فرم‌پذیر استاندارد)', standard: 'EN 10130' },
    { code: 'DC04', name: 'DC04 (کشش عمیق)', standard: 'EN 10130' },
    { code: 'ST14', name: 'ST14 (نورد سرد فوق کشش)', standard: 'DIN 1623' },
    { code: 'ST12', name: 'ST12 (کشش معمولی)', standard: 'DIN 1623' },
    { code: 'DX51D', name: 'DX51D (گالوانیزه)', standard: 'EN 10346' },
    { code: 'ST37', name: 'ST37 (ساختمانی/شاسی)', standard: 'DIN 17100' },
  ]);
  const [isGradeModalOpen, setIsGradeModalOpen] = useState(false);
  const [newGradeCode, setNewGradeCode] = useState('');
  const [newGradeName, setNewGradeName] = useState('');
  const [newGradeStandard, setNewGradeStandard] = useState('');

  // Form State for New Coil Receipt (strictly operator-entered, persisted by POST /api/sapco/coils)
  const [receiptNumber, setReceiptNumber] = useState('');
  const [coilNumber, setCoilNumber] = useState('');
  const [heatNumber, setHeatNumber] = useState('');
  const [selectedPartId, setSelectedPartId] = useState('');
  const [materialGrade, setMaterialGrade] = useState('DC01A');
  const [thicknessMm, setThicknessMm] = useState<number>(2.0);
  const [widthMm, setWidthMm] = useState<number>(1140);
  const [receivedWeightKg, setReceivedWeightKg] = useState<number>(0);

  // Modal for viewing verified End-to-End Heat & Consumption Traceability
  const [traceabilityCoilId, setTraceabilityCoilId] = useState<string | null>(null);

  const loadGrades = useCallback(async () => {
    try {
      const res = await fetch('/api/material-grades');
      if (!res.ok) return;
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        setMaterialGradesList(json.data);
      }
    } catch {
      // keep standard grade reference options
    }
  }, []);

  const loadVerifiedTraceabilityData = useCallback(async () => {
    setTraceabilityStatus('loading');
    setTraceabilityError(null);

    try {
      const [physCoils, issueDocs] = await Promise.all([
        fetch('/api/inventory/coils').then(async res => {
          if (!res.ok) {
            throw new Error(`خطای سرور در دریافت شناسنامه فیزیکی کلاف‌ها (HTTP ${res.status})`);
          }
          const json = await res.json();
          if (!json?.success || !Array.isArray(json.data)) {
            throw new Error(json?.error || 'پاسخ نامعتبر از سرویس کلاف‌های فیزیکی');
          }
          return json.data as PhysicalCoil[];
        }),
        fetch('/api/inventory/documents?type=ISSUE_RAW_MATERIAL').then(async res => {
          if (!res.ok) {
            throw new Error(`خطای سرور در دریافت اسناد حواله مصرف (HTTP ${res.status})`);
          }
          const json = await res.json();
          if (!json?.success || !Array.isArray(json.data)) {
            throw new Error(json?.error || 'پاسخ نامعتبر از سرویس اسناد انبار');
          }
          return (json.data as InventoryDocument[]).filter(
            doc => doc.postingStatus === 'POSTED' && doc.documentType === 'ISSUE_RAW_MATERIAL'
          );
        }),
      ]);

      setPhysicalCoils(physCoils);
      setPostedIssueDocs(issueDocs);
      setTraceabilityStatus('loaded');
    } catch (err) {
      console.error('[SapcoMaterialsView] Failed to load verified traceability data:', err);
      setPhysicalCoils([]);
      setPostedIssueDocs([]);
      setTraceabilityStatus('error');
      setTraceabilityError(
        err instanceof Error
          ? err.message
          : 'دریافت اطلاعات ردیابی مصرف و تخصیص قرارداد از سرور ناموفق بود.'
      );
    }
  }, []);

  useEffect(() => {
    loadGrades();
    loadVerifiedTraceabilityData();
  }, [loadGrades, loadVerifiedTraceabilityData]);

  const sanitizedCoils = useMemo(
    () =>
      Array.isArray(coils)
        ? coils.filter(
            c =>
              Boolean(c) &&
              typeof c.id === 'string' &&
              c.id.trim().length > 0 &&
              typeof c.coilNumber === 'string' &&
              c.coilNumber.trim().length > 0
          )
        : [],
    [coils]
  );

  // Build strictly verified rows from persisted backend data only (NO fabricated heat, batch, coil, or MO)
  const verifiedCoils: VerifiedSapcoCoilRow[] = useMemo(() => {
    const partsById = new Map(parts.map(p => [p.id, p]));
    const partsByCode = new Map(parts.map(p => [normalizeCode(p.code), p]));

    const physById = new Map<string, PhysicalCoil>();
    const physByCoilId = new Map<string, PhysicalCoil>();
    const physByPackNumber = new Map<string, PhysicalCoil>();
    for (const pc of physicalCoils) {
      if (pc.id) physById.set(normalizeCode(pc.id), pc);
      if (pc.coilId) physByCoilId.set(normalizeCode(pc.coilId), pc);
      if (pc.coilPackNumber) physByPackNumber.set(normalizeCode(pc.coilPackNumber), pc);
    }

    // Merge sanitizedCoils with any live warehouse physicalCoils not yet present in props
    const mergedCoils: SapcoCoilReceipt[] = [...sanitizedCoils];
    const seenCoilKeys = new Set<string>();
    for (const c of sanitizedCoils) {
      if (c.id) seenCoilKeys.add(normalizeCode(c.id));
      if (c.coilNumber) seenCoilKeys.add(normalizeCode(c.coilNumber));
    }
    for (const pc of physicalCoils) {
      const k1 = normalizeCode(pc.id);
      const k2 = normalizeCode(pc.coilId);
      const k3 = normalizeCode(pc.coilPackNumber);
      if ((k1 && seenCoilKeys.has(k1)) || (k2 && seenCoilKeys.has(k2)) || (k3 && seenCoilKeys.has(k3))) {
        continue;
      }
      const origKg = Number(pc.originalWeightKg || 0);
      const remKg = Math.max(0, Number(pc.remainingWeightKg || 0));
      const consumedKg = Math.max(0, Number((origKg - remKg).toFixed(3)));
      mergedCoils.push({
        id: pc.id,
        receiptNumber: pc.coilId || pc.coilPackNumber || pc.id,
        coilNumber: pc.coilPackNumber || pc.coilId || pc.id,
        partId: pc.partId || '',
        partCode: pc.partCode || '',
        partName: pc.partName || '',
        materialGrade: pc.materialGrade || 'DC01A',
        thicknessMm: Number(pc.thicknessMm || 0),
        widthMm: Number(pc.widthMm || 0),
        receivedWeightKg: origKg,
        consumedWeightKg: consumedKg,
        heatNumber: pc.heatNumber || '',
        receiptDate: pc.receiptDate || new Date().toISOString(),
        status: remKg <= 0.01 ? 'DEPLETED' : consumedKg > 0.01 ? 'IN_CUTTING' : 'IN_STOCK',
        isDemo: false,
      });
    }

    return mergedCoils.map(coil => {
      const liveCoilPart =
        (coil.partId ? partsById.get(coil.partId) : undefined) ||
        (coil.partCode ? partsByCode.get(normalizeCode(coil.partCode)) : undefined);

      const matchedPhysical =
        physById.get(normalizeCode(coil.id)) ||
        physByCoilId.get(normalizeCode(coil.id)) ||
        physByCoilId.get(normalizeCode(coil.coilNumber)) ||
        physByPackNumber.get(normalizeCode(coil.coilNumber));

      const verifiedHeat =
        cleanOptionalText(coil.heatNumber) ||
        cleanOptionalText(matchedPhysical?.heatNumber) ||
        null;

      const resolvedPartCode = liveCoilPart?.code || coil.partCode || matchedPhysical?.partCode || '';
      const resolvedPartName = liveCoilPart?.name || coil.partName || matchedPhysical?.partName || '';

      const knownOtherCoilIdentifiers = new Set<string>();
      for (const otherCoil of sanitizedCoils) {
        if (otherCoil === coil) continue;
        if (otherCoil.id) knownOtherCoilIdentifiers.add(normalizeCode(otherCoil.id));
        if (otherCoil.coilNumber) knownOtherCoilIdentifiers.add(normalizeCode(otherCoil.coilNumber));
      }
      for (const pc of physicalCoils) {
        if (matchedPhysical && pc === matchedPhysical) continue;
        if (pc.id) knownOtherCoilIdentifiers.add(normalizeCode(pc.id));
        if (pc.coilId) knownOtherCoilIdentifiers.add(normalizeCode(pc.coilId));
        if (pc.coilPackNumber) knownOtherCoilIdentifiers.add(normalizeCode(pc.coilPackNumber));
      }

      const verifiedIssueLinks: VerifiedCoilIssueLink[] = [];
      if (traceabilityStatus === 'loaded') {
        for (const doc of postedIssueDocs) {
          for (const line of doc.lines || []) {
            const matchResult = evaluateSapcoCoilIssueLineMatch({
              coilSerial: coil.coilNumber,
              coilId: coil.id,
              matchedPhysical,
              verifiedHeatNumber: verifiedHeat,
              partCode: resolvedPartCode,
              linePhysicalCoilId: line.physicalCoilId,
              lineCoilId: line.coilId,
              lineCoilPackNumber: line.coilPackNumber,
              lineLotNumber: line.lotNumber,
              lineHeatNumber: line.heatNumber,
              linePartCode: line.partCode,
              knownOtherCoilIdentifiers,
            });

            if (matchResult.matched) {
              verifiedIssueLinks.push({
                id: `${doc.id}-${line.lineNumber}`,
                documentNumber: doc.documentNumber,
                movementType: line.movementType || doc.movementType || '261',
                moCode: cleanOptionalText(doc.referenceNumber),
                contractNumber:
                  cleanOptionalText(line.contractNumber) ||
                  cleanOptionalText(doc.contractNumber),
                partCode: line.partCode || resolvedPartCode,
                partName: line.partName || resolvedPartName,
                quantityKg: Number(line.quantityKg ?? line.quantity ?? 0),
                documentDate: doc.documentDate,
                targetWarehouseName: doc.targetWarehouseName,
              });
            }
          }
        }
      }

      const verifiedReceived = Number(
        matchedPhysical?.originalWeightKg ?? coil.receivedWeightKg ?? 0
      );
      const verifiedRemaining =
        typeof matchedPhysical?.remainingWeightKg === 'number'
          ? Math.max(0, matchedPhysical.remainingWeightKg)
          : Math.max(0, Number(coil.receivedWeightKg || 0) - Number(coil.consumedWeightKg || 0));
      const verifiedConsumed = Math.max(0, verifiedReceived - verifiedRemaining);

      const contractAllocations: VerifiedContractAllocation[] = Array.isArray(
        matchedPhysical?.allocations
      )
        ? matchedPhysical.allocations
            .filter(a => Boolean(a?.contractNumber))
            .map(a => ({
              contractId: a.contractId,
              contractNumber: a.contractNumber,
              allocatedWeightKg: Number(a.allocatedWeightKg || 0),
              ownership: a.ownership,
            }))
        : [];

      return {
        ...coil,
        partId: liveCoilPart?.id || coil.partId,
        partCode: resolvedPartCode,
        partName: resolvedPartName,
        receivedWeightKg: verifiedReceived,
        consumedWeightKg: verifiedConsumed,
        verifiedHeatNumber: verifiedHeat,
        verifiedRemainingWeightKg: verifiedRemaining,
        verifiedConsumedWeightKg: verifiedConsumed,
        warehouseName: matchedPhysical?.warehouseName,
        warehouseLocationCode: matchedPhysical?.warehouseLocationCode,
        ownership: matchedPhysical?.ownership,
        physicalStatus: matchedPhysical?.physicalStatus,
        contractAllocations,
        verifiedIssueLinks,
      };
    });
  }, [sanitizedCoils, parts, physicalCoils, postedIssueDocs, traceabilityStatus]);

  const coilsFetchStatus: FetchStatus = coilsError
    ? 'error'
    : loading
    ? 'loading'
    : 'loaded';
  const coilsFetchError = coilsError;

  const traceabilityCoil = useMemo(
    () => verifiedCoils.find(c => c.id === traceabilityCoilId) || null,
    [verifiedCoils, traceabilityCoilId]
  );

  const handleAddGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGradeCode.trim() || !newGradeName.trim()) return;
    try {
      const res = await fetch('/api/material-grades', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: newGradeCode.trim(),
          name: newGradeName.trim(),
          standard: newGradeStandard.trim() || 'استاندارد ساپکو',
        }),
      });
      const json = await res.json();
      if (json.success) {
        setMaterialGrade(newGradeCode.trim().toUpperCase());
        setNewGradeCode('');
        setNewGradeName('');
        setNewGradeStandard('');
        setIsGradeModalOpen(false);
        await loadGrades();
      }
    } catch (err) {
      console.error('Error adding grade', err);
    }
  };

  const handleDeleteGrade = async (code: string) => {
    try {
      await fetch(`/api/material-grades/${code}`, { method: 'DELETE' });
      await loadGrades();
    } catch (err) {
      console.error(err);
    }
  };

  const handleRefreshAll = async () => {
    await Promise.all([onRefresh(), loadVerifiedTraceabilityData()]);
  };

  if ((loading || coilsFetchStatus === 'loading') && verifiedCoils.length === 0) {
    return <InventoryModuleSkeleton />;
  }

  const rawParts = parts.filter(p => p.category === 'RAW_MATERIAL');

  const filteredCoils = verifiedCoils.filter(c => {
    if (gradeFilter !== 'ALL' && c.materialGrade !== gradeFilter) return false;
    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      const matchIssueLink = c.verifiedIssueLinks.some(
        link =>
          link.documentNumber.toLowerCase().includes(q) ||
          (link.moCode && link.moCode.toLowerCase().includes(q)) ||
          (link.contractNumber && link.contractNumber.toLowerCase().includes(q))
      );
      const matchAllocation = c.contractAllocations.some(a =>
        a.contractNumber.toLowerCase().includes(q)
      );
      return (
        c.coilNumber.toLowerCase().includes(q) ||
        c.receiptNumber.toLowerCase().includes(q) ||
        c.partName.toLowerCase().includes(q) ||
        (c.verifiedHeatNumber && c.verifiedHeatNumber.toLowerCase().includes(q)) ||
        matchIssueLink ||
        matchAllocation
      );
    }
    return true;
  });

  const totalReceivedKg = verifiedCoils.reduce((acc, c) => acc + c.receivedWeightKg, 0);
  const remainingKg = verifiedCoils.reduce((acc, c) => acc + c.verifiedRemainingWeightKg, 0);
  const coilsWithHeatCount = verifiedCoils.filter(c => Boolean(c.verifiedHeatNumber)).length;
  const verifiedIssueLinksCount = verifiedCoils.reduce(
    (acc, c) => acc + c.verifiedIssueLinks.length,
    0
  );

  const handleCreateCoil = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanReceipt = receiptNumber.trim();
    const cleanCoil = coilNumber.trim();
    const cleanHeat = heatNumber.trim();

    if (!cleanReceipt || !cleanCoil || !selectedPartId || receivedWeightKg <= 0) {
      setErrorMsg('لطفاً شماره رسید، شماره سریال کویل، ماده اولیه مرتبط و وزن واقعی کلاف را وارد کنید.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const payload: Record<string, unknown> = {
        receiptNumber: cleanReceipt,
        coilNumber: cleanCoil,
        partId: selectedPartId,
        materialGrade,
        thicknessMm: Number(thicknessMm),
        widthMm: Number(widthMm),
        receivedWeightKg: Number(receivedWeightKg),
      };
      if (cleanHeat) {
        payload.heatNumber = cleanHeat;
      }

      const res = await fetch('/api/sapco/coils', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در ثبت رسید کلاف ساپکو');
      }

      setShowModal(false);
      setReceiptNumber('');
      setCoilNumber('');
      setHeatNumber('');
      setReceivedWeightKg(0);
      setToastNotice({
        title: `رسید کلاف ${cleanCoil} با موفقیت در سرور ثبت شد`,
        detail: cleanHeat
          ? `شماره ذوب ${cleanHeat} در شناسنامه کلاف ذخیره گردید.`
          : 'این کلاف بدون شماره ذوب ثبت شد و در جدول با وضعیت «ثبت نشده» نمایش داده می‌شود.',
      });
      await handleRefreshAll();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = () => {
    const headers = [
      'شماره رسید ساپکو',
      'شماره سریال کویل',
      'شماره ذوب (Heat No)',
      'عنوان ورق',
      'گرید آلیاژ',
      'ضخامت (mm)',
      'عرض (mm)',
      'وزن ورودی (kg)',
      'مصرف شده (kg)',
      'مانده (kg)',
      'اسناد حواله مصرف تأییدشده (۲۶۱ / MO)',
      'قراردادهای تخصیص‌یافته',
      'وضعیت',
    ];
    const rows = filteredCoils.map(c => [
      c.receiptNumber,
      c.coilNumber,
      c.verifiedHeatNumber || 'ثبت نشده',
      c.partName,
      c.materialGrade,
      c.thicknessMm,
      c.widthMm,
      c.receivedWeightKg,
      Number(c.verifiedConsumedWeightKg.toFixed(2)),
      Number(c.verifiedRemainingWeightKg.toFixed(2)),
      c.verifiedIssueLinks.length > 0
        ? c.verifiedIssueLinks
            .map(link => `${link.documentNumber}${link.moCode ? ` (${link.moCode})` : ''}`)
            .join(' | ')
        : traceabilityStatus === 'error'
        ? 'خطا در دریافت داده'
        : 'ثبت نشده',
      c.contractAllocations.length > 0
        ? c.contractAllocations.map(a => a.contractNumber).join(' | ')
        : 'ثبت نشده',
      c.status === 'IN_STOCK' ? 'موجود در انبار' : 'در حال مصرف / برش',
    ]);
    exportToCsv(`ردیابی_تاییدشده_کلاف_ساپکو_${Date.now()}`, headers, rows);
  };

  const coilColumns: FioriTableColumn<VerifiedSapcoCoilRow>[] = [
    {
      key: 'coilNumber',
      header: 'شماره رسید و سریال کویل',
      nowrap: true,
      sortValue: c => c.coilNumber,
      sortable: true,
      render: coil => (
        <div>
          <button
            type="button"
            onClick={() => traceDocument(coil.coilNumber, 'COILS')}
            className="sap-doc-link fiori-ltr-code font-mono font-bold"
            title="رهگیری سریال کویل در موجودی رول‌ها"
          >
            {coil.coilNumber}
          </button>
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] mt-0.5">
            رسید:{' '}
            <button
              type="button"
              onClick={() => traceDocument(coil.receiptNumber, 'INVENTORY_LEDGER')}
              className="sap-doc-link fiori-ltr-code"
            >
              {coil.receiptNumber}
            </button>
          </div>
          <div className="flex items-center gap-1.5 mt-1 flex-wrap">
            {coil.ownership && (
              <span
                className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-sm border ${
                  coil.ownership === 'SAPCO_SUPPLIER_OWNED'
                    ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                    : 'bg-[#f5f5f5] text-[#555555] border-[#d9d9d9]'
                }`}
              >
                {coil.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'امانی ساپکو' : 'ملکی کارخانه'}
              </span>
            )}
            {coil.warehouseName && (
              <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                {coil.warehouseName}
                {coil.warehouseLocationCode ? ` (${coil.warehouseLocationCode})` : ''}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'heatNumber',
      header: 'شماره ذوب (Heat No)',
      nowrap: true,
      sortValue: c => c.verifiedHeatNumber || '',
      sortable: true,
      render: coil => (
        <div className="space-y-1">
          {coil.verifiedHeatNumber ? (
            <FioriObjectStatus
              tone="brand"
              size="sm"
              ltrCode
              label={coil.verifiedHeatNumber}
            />
          ) : (
            <FioriObjectStatus
              tone="neutral"
              size="sm"
              label="شماره ذوب ثبت نشده"
            />
          )}
          {coil.contractAllocations.length > 0 && (
            <div className="text-[10px] text-[var(--fiori-text-secondary)] font-mono">
              قرارداد:{' '}
              <span className="fiori-ltr-code font-semibold text-[var(--fiori-text-primary)]">
                {coil.contractAllocations[0].contractNumber}
              </span>
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'specs',
      header: 'مشخصات ورق و گرید',
      sortValue: c => c.partName,
      sortable: true,
      render: coil => (
        <div className="max-w-[230px]">
          <div className="font-semibold text-[var(--fiori-text-primary)] leading-snug">
            {coil.partName}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 font-mono">
            گرید <span className="fiori-ltr-code">{coil.materialGrade}</span> ·{' '}
            {toPersianDigits(coil.thicknessMm)}×{toPersianDigits(coil.widthMm)} mm
          </div>
        </div>
      ),
    },
    {
      key: 'weights',
      header: 'وزن دریافتی / مانده',
      nowrap: true,
      isMono: true,
      sortValue: c => c.verifiedRemainingWeightKg,
      sortable: true,
      render: coil => {
        const rem = coil.verifiedRemainingWeightKg;
        const remPercent = Math.round((rem / Math.max(1, coil.receivedWeightKg)) * 100);
        return (
          <div>
            <div className="font-semibold text-[var(--fiori-positive)]">
              مانده: {formatWeightKg(rem)} ({toPersianDigits(remPercent)}٪)
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
              ورودی: {formatWeightKg(coil.receivedWeightKg)}
            </div>
          </div>
        );
      },
    },
    {
      key: 'linkedBatches',
      header: 'حواله‌های مصرف تأییدشده (۲۶۱)',
      render: coil => {
        if (traceabilityStatus === 'loading') {
          return (
            <FioriObjectStatus
              tone="neutral"
              size="sm"
              label="در حال بارگذاری..."
            />
          );
        }
        if (traceabilityStatus === 'error') {
          return (
            <FioriObjectStatus
              tone="negative"
              size="sm"
              label="خطا در دریافت داده"
            />
          );
        }
        if (coil.verifiedIssueLinks.length === 0) {
          return (
            <FioriObjectStatus
              tone="neutral"
              size="sm"
              label="پیوند تولید ثبت نشده"
            />
          );
        }
        return (
          <div className="flex flex-wrap gap-1.5">
            {coil.verifiedIssueLinks.map(link => (
              <span
                key={link.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] text-[11px]"
              >
                <button
                  type="button"
                  onClick={() => traceDocument(link.documentNumber, 'INVENTORY_LEDGER')}
                  className="sap-doc-link fiori-ltr-code font-mono font-semibold"
                  title="مشاهده سند حواله مصرف ۲۶۱ در کاردکس انبار"
                >
                  {link.documentNumber}
                </button>
                {link.moCode && (
                  <>
                    <span className="text-[var(--fiori-text-muted)]">|</span>
                    <button
                      type="button"
                      onClick={() => traceDocument(link.moCode!, 'WIP_TRACEABILITY')}
                      className="sap-doc-link fiori-ltr-code font-mono font-semibold"
                      title="رهگیری دستور ساخت در جریان تولید (WIP)"
                    >
                      {link.moCode}
                    </button>
                  </>
                )}
                <span className="text-[var(--fiori-text-secondary)] font-mono">
                  ({formatWeightKg(link.quantityKg)})
                </span>
              </span>
            ))}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'عملیات',
      align: 'left',
      nowrap: true,
      render: coil => (
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => setTraceabilityCoilId(coil.id)}
            className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer inline-flex items-center gap-1"
            title="مشاهده شجره‌نامه ذوب و اسناد مصرف تأییدشده"
          >
            <Compass className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>شجره‌نامه</span>
          </button>

          <button
            type="button"
            onClick={() => traceDocument(coil.coilNumber, 'COILS')}
            className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer inline-flex items-center gap-1"
            title="صدور حواله مصرف رسمی ۲۶۱ در ماژول کلاف‌های انبار"
          >
            <ArrowUpLeft className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>حواله ۲۶۱</span>
          </button>
        </div>
      ),
    },
  ];

  const traceabilityKpiValue =
    traceabilityStatus === 'loading'
      ? '—'
      : traceabilityStatus === 'error'
      ? 'نامشخص'
      : toPersianDigits(verifiedIssueLinksCount);

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="کلاف‌های انبار، مواد امانی ساپکو و ردیابی مصرف تولید"
      subtitle="متصل مستقیم به موجودی کلاف‌های فیزیکی انبار ورق (Physical Coils) و اسناد حواله مصرف تأییدشده (۲۶۱) در پایگاه داده"
      status={
        coilsFetchStatus === 'error' ? (
          <FioriObjectStatus tone="negative" size="sm" label="خطا در دریافت کلاف‌ها" />
        ) : coilsFetchStatus === 'loading' ? (
          <FioriObjectStatus tone="neutral" size="sm" label="در حال بارگذاری..." />
        ) : (
          <FioriObjectStatus
            tone="brand"
            size="sm"
            label={`${toPersianDigits(verifiedCoils.length)} کلاف ثبت‌شده`}
          />
        )
      }
      collapsibleFilters={false}
      headerActions={
        <div className="flex items-center gap-2 flex-wrap">
          <InlinePageGuideButton
            routeContext={{ tab: 'sapco' }}
            label="آموزش ردیابی ذوب و سناریوها"
          />
          <button
            type="button"
            onClick={handleRefreshAll}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>بروزرسانی</span>
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={filteredCoils.length === 0}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>خروجی اکسل ردیابی</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setReceiptNumber('');
              setCoilNumber('');
              setHeatNumber('');
              setReceivedWeightKg(0);
              if (rawParts[0] && !selectedPartId) setSelectedPartId(rawParts[0].id);
              setShowModal(true);
            }}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ثبت رسید کلاف ساپکو</span>
          </button>
        </div>
      }
      kpiStrip={
        <FioriKpiStrip
          columns={4}
          items={[
            {
              id: 'coils-count',
              label: 'کلاف‌های دارای شماره ذوب ثبت‌شده',
              value:
                coilsFetchStatus === 'error'
                  ? 'نامشخص'
                  : `${toPersianDigits(coilsWithHeatCount)} از ${toPersianDigits(verifiedCoils.length)}`,
              unit: coilsFetchStatus === 'error' ? '' : 'رول ورق',
              tone: coilsFetchStatus === 'error' ? 'negative' : 'brand',
              icon: <Tag className="w-4 h-4" />,
            },
            {
              id: 'total-received',
              label: 'مجموع وزن ورودی ساپکو',
              value: coilsFetchStatus === 'error' ? 'نامشخص' : formatWeightKg(totalReceivedKg),
              tone: coilsFetchStatus === 'error' ? 'negative' : 'neutral',
              icon: <Scale className="w-4 h-4" />,
            },
            {
              id: 'remaining-kg',
              label: 'مانده خالص در انبار ورق',
              value: coilsFetchStatus === 'error' ? 'نامشخص' : formatWeightKg(remainingKg),
              tone: coilsFetchStatus === 'error' ? 'negative' : 'positive',
              icon: <CheckCircle2 className="w-4 h-4" />,
            },
            {
              id: 'linked-batches',
              label: 'اسناد حواله مصرف تأییدشده (۲۶۱)',
              value: traceabilityKpiValue,
              unit: traceabilityStatus === 'loaded' ? 'سند مصرف' : '',
              tone:
                traceabilityStatus === 'error'
                  ? 'negative'
                  : traceabilityStatus === 'loading'
                  ? 'neutral'
                  : verifiedIssueLinksCount > 0
                  ? 'positive'
                  : 'neutral',
              icon: <GitBranch className="w-4 h-4" />,
            },
          ]}
        />
      }
      filterBar={
        <div className="flex flex-col sm:flex-row gap-2.5 items-stretch sm:items-center justify-between">
          <div className="relative w-full sm:w-96">
            <Search className="w-4 h-4 absolute right-3 top-2 text-[var(--fiori-text-secondary)] pointer-events-none" />
            <input
              type="text"
              placeholder="جستجوی شماره ذوب، سریال کویل، سند حواله یا دستور ساخت (MO)..."
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="fiori-input w-full pr-9 pl-3 py-1.5"
            />
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto pb-0.5 sm:pb-0">
            {['ALL', 'DC04', 'DC01A', 'ST14', 'DX51D', 'ST37'].map(grade => (
              <button
                key={grade}
                type="button"
                onClick={() => setGradeFilter(grade)}
                className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] text-xs font-medium transition-colors cursor-pointer shrink-0 border whitespace-nowrap ${
                  gradeFilter === grade
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                    : 'bg-[var(--fiori-bg-surface)] hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                }`}
              >
                {grade === 'ALL' ? 'همه گریدها' : `گرید ${grade}`}
              </button>
            ))}
            <ClearFiltersButton
              size="xs"
              visible={Boolean(searchTerm.trim()) || gradeFilter !== 'ALL'}
              onClick={() => {
                setSearchTerm('');
                setGradeFilter('ALL');
              }}
            />
          </div>
        </div>
      }
    >
      {/* API Failure Banners — Honest, Never Fabricated */}
      {coilsFetchStatus === 'error' && (
        <FioriMessageStrip
          tone="error"
          title="خطا در دریافت فهرست کلاف‌های ساپکو از سرور"
          actions={
            <button
              type="button"
              onClick={handleRefreshAll}
              className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer"
            >
              تلاش مجدد
            </button>
          }
        >
          {coilsFetchError || 'امکان بارگذاری فهرست کلاف‌ها از پایگاه داده وجود ندارد. هیچ داده پیش‌فرض یا شبیه‌سازی‌شده‌ای نمایش داده نمی‌شود.'}
        </FioriMessageStrip>
      )}

      {traceabilityStatus === 'error' && (
        <FioriMessageStrip
          tone="warning"
          title="اطلاعات پیوند حواله‌های مصرف و تخصیص قرارداد در دسترس نیست"
          actions={
            <button
              type="button"
              onClick={handleRefreshAll}
              className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer"
            >
              تلاش مجدد
            </button>
          }
        >
          {traceabilityError || 'دریافت اسناد حواله مصرف ۲۶۱ از سرور با خطا مواجه شد. وضعیت پیوندها تا زمان دریافت موفق «نامشخص» باقی می‌ماند.'}
        </FioriMessageStrip>
      )}

      {/* Toast Feedback */}
      {toastNotice && (
        <FioriMessageStrip
          tone="success"
          title={toastNotice.title}
          onClose={() => setToastNotice(null)}
        >
          {toastNotice.detail}
        </FioriMessageStrip>
      )}

      {/* Coils & Verified Heat/Issue Traceability Table */}
      <FioriDataTable<VerifiedSapcoCoilRow>
        data={filteredCoils}
        rowKey={c => c.id}
        columns={coilColumns}
        compact
        emptyState={
          <div className="py-6 text-center space-y-1">
            <div className="text-xs font-semibold text-[var(--fiori-text-primary)]">
              {coilsFetchStatus === 'error'
                ? 'داده کلاف‌ها از سرور دریافت نشد'
                : verifiedCoils.length === 0
                ? 'هیچ رسید کلاف ساپکویی ثبت نشده است'
                : 'کلافی مطابق با فیلتر جستجو یافت نشد'}
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">
              {coilsFetchStatus === 'error'
                ? 'پس از برقراری ارتباط با سرور روی «تلاش مجدد» کلیک کنید.'
                : verifiedCoils.length === 0
                ? 'برای ثبت واقعی ورود کلاف از دکمه «ثبت رسید کلاف ساپکو» در بالای صفحه استفاده کنید.'
                : 'عبارت جستجو یا فیلتر گرید را تغییر دهید.'}
            </div>
          </div>
        }
      />

      {/* ==================================================================== */}
      {/* MODAL 1: NEW SAPCO COIL RECEIPT (STRICTLY REAL PERSISTED FIELDS)     */}
      {/* ==================================================================== */}
      <FioriDialog
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title="ثبت رسید ورود کلاف ساپکو"
        subtitle="فقط اطلاعات واقعی و ثبت‌شده توسط اپراتور در سرور ذخیره می‌شود؛ هیچ کد یا شماره ذوب ساختگی تولید نمی‌شود."
        icon={<Layers className="w-4 h-4" />}
        tone="brand"
        size="lg"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowModal(false)}
              disabled={submitting}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sapco-create-coil-form"
              disabled={submitting}
              className="sap-btn-emphasized px-5 py-1.5 text-xs disabled:opacity-50 cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت رسید کلاف در سیستم'}
            </button>
          </>
        }
      >
        {errorMsg && (
          <FioriMessageStrip tone="error" compact>
            {errorMsg}
          </FioriMessageStrip>
        )}

        <form id="sapco-create-coil-form" onSubmit={handleCreateCoil} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره رسید حواله ساپکو <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="شماره رسید رسمی ساپکو را وارد کنید"
                value={receiptNumber}
                onChange={e => setReceiptNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                شماره سریال کویل <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="شماره سریال درج‌شده روی تگ کویل"
                value={coilNumber}
                onChange={e => setCoilNumber(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
          </div>

          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
            <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
              شماره ذوب فولاد (Heat Number — مطابق گواهی آنالیز ذوب)
            </label>
            <input
              type="text"
              placeholder="در صورت موجود بودن در گواهی آنالیز وارد کنید (در غیر این صورت خالی بگذارید)"
              value={heatNumber}
              onChange={e => setHeatNumber(e.target.value)}
              className="fiori-input w-full px-3 py-1.5 font-mono font-semibold fiori-ltr-code"
            />
            <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-1">
              در صورت خالی ماندن این فیلد، سیستم مقدار ساختگی تولید نمی‌کند و وضعیت را «شماره ذوب ثبت نشده» نمایش می‌دهد.
            </p>
          </div>

          <div>
            <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
              ماده اولیه مرتبط در کاتالوگ (متصل به اطلاعات پایه) <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <SearchableSelect
              value={selectedPartId}
              onChange={val => setSelectedPartId(val)}
              placeholder="-- جستجو و انتخاب ورق / ماده اولیه --"
              searchPlaceholder="جستجو با کد یا عنوان کالا..."
              options={rawParts.map(p => ({
                value: p.id,
                label: p.name,
                sublabel: `${p.code} • ${p.unit || 'کیلوگرم'}`,
                badge: 'ماده اولیه',
              }))}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--fiori-text-primary)] font-semibold">گرید آلیاژ</label>
                <button
                  type="button"
                  onClick={() => setIsGradeModalOpen(true)}
                  className="text-[10px] text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-semibold cursor-pointer"
                >
                  + گرید جدید
                </button>
              </div>
              <select
                value={materialGrade}
                onChange={e => setMaterialGrade(e.target.value)}
                className="fiori-input w-full px-2.5 py-1.5 font-mono font-semibold cursor-pointer"
              >
                {materialGradesList.map(g => (
                  <option key={g.code} value={g.code}>
                    {g.code} — {g.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">ضخامت (mm)</label>
              <input
                type="number"
                step="0.05"
                min={0.1}
                value={thicknessMm}
                onChange={e => setThicknessMm(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">عرض کویل (mm)</label>
              <input
                type="number"
                min={100}
                value={widthMm}
                onChange={e => setWidthMm(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
              وزن دریافتی کلاف (کیلوگرم) <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="number"
              required
              min={1}
              placeholder="وزن خالص باسکول (کیلوگرم)"
              value={receivedWeightKg || ''}
              onChange={e => setReceivedWeightKg(Number(e.target.value))}
              className="fiori-input w-full px-3 py-1.5 font-mono font-semibold"
            />
          </div>
        </form>
      </FioriDialog>

      {/* ==================================================================== */}
      {/* MODAL 2: VERIFIED HEAT & CONSUMPTION TRACEABILITY TREE               */}
      {/* ==================================================================== */}
      <FioriDialog
        isOpen={Boolean(traceabilityCoil)}
        onClose={() => setTraceabilityCoilId(null)}
        title={
          traceabilityCoil
            ? traceabilityCoil.verifiedHeatNumber
              ? `شجره‌نامه ردیابی ذوب ${traceabilityCoil.verifiedHeatNumber}`
              : `شجره‌نامه ردیابی کلاف ${traceabilityCoil.coilNumber}`
            : 'شجره‌نامه ردیابی'
        }
        subtitle="فقط داده‌ها و اسناد تأییدشده (POSTED) در پایگاه داده نمایش داده می‌شوند"
        icon={<Compass className="w-4 h-4" />}
        tone="brand"
        size="lg"
        footer={
          <div className="flex items-center justify-between w-full gap-2 flex-wrap">
            {traceabilityCoil && (
              <button
                type="button"
                onClick={() => {
                  const cNum = traceabilityCoil.coilNumber;
                  setTraceabilityCoilId(null);
                  traceDocument(cNum, 'COILS');
                }}
                className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer inline-flex items-center gap-1.5"
              >
                <ArrowUpLeft className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>ثبت حواله مصرف رسمی ۲۶۱ در انبار کلاف‌ها</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setTraceabilityCoilId(null)}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              بستن شجره‌نامه
            </button>
          </div>
        }
      >
        {traceabilityCoil && (
          <div className="space-y-3.5 text-xs">
            {/* Step 1: Verified Coil & Heat Identity */}
            <div className="p-3.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-2">
              <div className="font-semibold text-[var(--fiori-text-primary)]">
                ۱. شناسنامه ثبت‌شده کلاف و شماره ذوب
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]">
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">شماره ذوب (Heat No): </span>
                  {traceabilityCoil.verifiedHeatNumber ? (
                    <strong className="fiori-ltr-code font-mono text-[var(--fiori-brand)]">
                      {traceabilityCoil.verifiedHeatNumber}
                    </strong>
                  ) : (
                    <span className="text-[var(--fiori-text-muted)] font-semibold">ثبت نشده</span>
                  )}
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">سریال کلاف: </span>
                  <button
                    type="button"
                    onClick={() => {
                      const cNum = traceabilityCoil.coilNumber;
                      setTraceabilityCoilId(null);
                      traceDocument(cNum, 'COILS');
                    }}
                    className="sap-doc-link fiori-ltr-code font-mono font-bold"
                  >
                    {traceabilityCoil.coilNumber}
                  </button>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">شماره رسید ساپکو: </span>
                  <button
                    type="button"
                    onClick={() => {
                      const rNum = traceabilityCoil.receiptNumber;
                      setTraceabilityCoilId(null);
                      traceDocument(rNum, 'INVENTORY_LEDGER');
                    }}
                    className="sap-doc-link fiori-ltr-code font-mono font-bold"
                  >
                    {traceabilityCoil.receiptNumber}
                  </button>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">گرید و ابعاد: </span>
                  <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)]">
                    {traceabilityCoil.materialGrade} ({traceabilityCoil.thicknessMm}×
                    {traceabilityCoil.widthMm})
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">وزن کل / مانده: </span>
                  <strong className="font-mono text-[var(--fiori-text-primary)]">
                    {formatWeightKg(traceabilityCoil.receivedWeightKg)} /{' '}
                    {formatWeightKg(traceabilityCoil.verifiedRemainingWeightKg)}
                  </strong>
                </div>
                <div>
                  <span className="text-[var(--fiori-text-secondary)]">محل نگهداری: </span>
                  <strong className="text-[var(--fiori-text-primary)]">
                    {traceabilityCoil.warehouseName
                      ? `${traceabilityCoil.warehouseName}${
                          traceabilityCoil.warehouseLocationCode
                            ? ` (${traceabilityCoil.warehouseLocationCode})`
                            : ''
                        }`
                      : 'ثبت نشده'}
                  </strong>
                </div>
              </div>
            </div>

            {/* Step 2: Verified Contract Allocations */}
            <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
              <div className="bg-[var(--fiori-bg-subtle)] px-3.5 py-2 border-b border-[var(--fiori-border-default)] font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <Info className="w-4 h-4 text-[var(--fiori-brand)]" />
                <span>۲. تخصیص‌های ثبت‌شده به قراردادها</span>
              </div>
              <div className="divide-y divide-[var(--fiori-border-subtle)]">
                {traceabilityStatus === 'loading' ? (
                  <div className="p-3.5 text-center text-[var(--fiori-text-secondary)]">
                    در حال دریافت تخصیص‌های قرارداد...
                  </div>
                ) : traceabilityStatus === 'error' ? (
                  <div className="p-3.5 text-center text-[var(--fiori-negative)]">
                    دریافت اطلاعات تخصیص قرارداد از سرور با خطا مواجه شد.
                  </div>
                ) : traceabilityCoil.contractAllocations.length === 0 ? (
                  <div className="p-3.5 text-center text-[var(--fiori-text-secondary)]">
                    تخصیص قراردادی برای این کلاف در پایگاه داده ثبت نشده است.
                  </div>
                ) : (
                  traceabilityCoil.contractAllocations.map((alloc, idx) => (
                    <div
                      key={`${alloc.contractId}-${idx}`}
                      className="p-3 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2">
                        <span className="fiori-ltr-code font-mono font-semibold text-[var(--fiori-text-primary)]">
                          {alloc.contractNumber}
                        </span>
                        {alloc.ownership && (
                          <FioriObjectStatus
                            tone={alloc.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'brand' : 'neutral'}
                            size="sm"
                            label={
                              alloc.ownership === 'SAPCO_SUPPLIER_OWNED'
                                ? 'امانی ساپکو'
                                : 'مالکیت شرکت'
                            }
                          />
                        )}
                      </div>
                      <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                        وزن تخصیص: {formatWeightKg(alloc.allocatedWeightKg)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Step 3: Verified Posted Production Issue Documents (261 -> MO) */}
            <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
              <div className="bg-[var(--fiori-bg-subtle)] px-3.5 py-2 border-b border-[var(--fiori-border-default)] font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-[var(--fiori-positive)]" />
                <span>۳. اسناد حواله مصرف تأییدشده (۲۶۱) و دستورات ساخت مرتبط</span>
              </div>
              <div className="divide-y divide-[var(--fiori-border-subtle)]">
                {traceabilityStatus === 'loading' ? (
                  <div className="p-4 text-center text-[var(--fiori-text-secondary)]">
                    در حال بررسی اسناد حواله مصرف در پایگاه داده...
                  </div>
                ) : traceabilityStatus === 'error' ? (
                  <div className="p-4 text-center text-[var(--fiori-negative)]">
                    خطا در دریافت اسناد حواله مصرف از سرور. امکان نمایش پیوندهای تولید در حال حاضر وجود ندارد.
                  </div>
                ) : traceabilityCoil.verifiedIssueLinks.length === 0 ? (
                  <div className="p-4 text-center text-[var(--fiori-text-secondary)] space-y-1">
                    <p className="font-medium text-[var(--fiori-text-primary)]">
                      هیچ سند حواله مصرف تأییدشده‌ای (۲۶۱) برای این کلاف ثبت نشده است.
                    </p>
                    <p className="text-[11px]">
                      پیوند کلاف به دستور ساخت فقط پس از ثبت سند رسمی حواله مصرف (۲۶۱) در ماژول کلاف‌های انبار یا Backflush تولید در این بخش نمایش داده می‌شود.
                    </p>
                  </div>
                ) : (
                  traceabilityCoil.verifiedIssueLinks.map(link => (
                    <div
                      key={link.id}
                      className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              setTraceabilityCoilId(null);
                              traceDocument(link.documentNumber, 'INVENTORY_LEDGER');
                            }}
                            className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white font-mono font-semibold text-[11px] fiori-ltr-code cursor-pointer"
                          >
                            {link.documentNumber}
                          </button>
                          {link.moCode ? (
                            <button
                              type="button"
                              onClick={() => {
                                setTraceabilityCoilId(null);
                                traceDocument(link.moCode!, 'WIP_TRACEABILITY');
                              }}
                              className="sap-doc-link fiori-ltr-code font-mono font-bold"
                            >
                              {link.moCode}
                            </button>
                          ) : (
                            <span className="text-[var(--fiori-text-muted)] text-[11px]">
                              بدون شماره دستور ساخت مرجع
                            </span>
                          )}
                          <FioriObjectStatus tone="positive" size="sm" label={`نوع ${toPersianDigits(link.movementType)} · تأییدشده`} />
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1">
                          ماده مصرفی:{' '}
                          <span className="font-semibold text-[var(--fiori-text-primary)]">
                            {link.partName}
                          </span>{' '}
                          (<span className="fiori-ltr-code font-mono">{link.partCode}</span>)
                          {' · '}
                          تاریخ سند: {formatToJalali(link.documentDate)}
                        </div>
                      </div>
                      <div className="text-left font-mono shrink-0">
                        <div className="font-semibold text-[var(--fiori-text-primary)]">
                          وزن حواله: {formatWeightKg(link.quantityKg)}
                        </div>
                        {link.contractNumber && (
                          <div className="text-[11px] text-[var(--fiori-text-secondary)] fiori-ltr-code">
                            {link.contractNumber}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </FioriDialog>

      {/* Dynamic Steel Grades Management Modal */}
      <FioriDialog
        isOpen={isGradeModalOpen}
        onClose={() => setIsGradeModalOpen(false)}
        title="مدیریت گریدهای آلیاژ فولاد ساپکو"
        icon={<Settings className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsGradeModalOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              بستن
            </button>
            <button
              type="submit"
              form="sapco-add-grade-form"
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              + ذخیره گرید
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="space-y-1.5 max-h-48 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
            {materialGradesList.map(g => (
              <div key={g.code} className="flex items-center justify-between py-2 px-1 text-xs">
                <div>
                  <span className="fiori-ltr-code font-semibold text-[var(--fiori-text-primary)] font-mono">{g.code}</span>
                  <span className="text-[var(--fiori-text-secondary)] mr-2 text-[11px]">{g.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteGrade(g.code)}
                  className="text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] p-1 rounded-[var(--fiori-radius-sm)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          <form id="sapco-add-grade-form" onSubmit={handleAddGrade} className="pt-3 border-t border-[var(--fiori-border-subtle)] space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">کد گرید *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: CR240"
                  value={newGradeCode}
                  onChange={e => setNewGradeCode(e.target.value)}
                  className="fiori-input w-full px-2.5 py-1.5 font-mono text-xs uppercase"
                />
              </div>
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">استاندارد مرجع</label>
                <input
                  type="text"
                  placeholder="DIN 1623"
                  value={newGradeStandard}
                  onChange={e => setNewGradeStandard(e.target.value)}
                  className="fiori-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
            <div>
              <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">عنوان فارسی *</label>
              <input
                type="text"
                required
                placeholder="مثال: ورق استحکام بالا"
                value={newGradeName}
                onChange={e => setNewGradeName(e.target.value)}
                className="fiori-input w-full px-2.5 py-1.5 text-xs"
              />
            </div>
          </form>
        </div>
      </FioriDialog>
    </FioriDynamicPage>
  );
};
