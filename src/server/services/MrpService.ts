import { getPrismaClient } from '../db/prisma';

export interface MaterialRequirementItem {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  unit: string;
  level: number;
  quantityPerParent: number;
  grossRequirement: number;
  scrapAllowancePercent: number;
  effectiveGrossRequirement: number;
  parentItemId?: string;
  parentItemCode?: string;
  parentItemName?: string;
}

export interface MaterialRequirementSummary {
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: string;
  unit: string;
  totalGrossRequirement: number;
  totalEffectiveGrossRequirement: number;
  levelsFound: number[];
}

export interface CalculateMrpResponse {
  success: boolean;
  workOrder: {
    id: string;
    orderNumber: string;
    plannedQuantity: number;
    status: string;
    item: {
      id: string;
      code: string;
      name: string;
      type: string;
      unit: string;
    };
  };
  totalComponentCount: number;
  maxBomLevel: number;
  requirements: MaterialRequirementItem[];
  summary: MaterialRequirementSummary[];
}

let testPrismaOverride: any = null;
export function __setMrpServicePrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function summarizeRequirements(requirementsList: MaterialRequirementItem[]): {
  maxLevel: number;
  summary: MaterialRequirementSummary[];
} {
  const summaryMap = new Map<string, MaterialRequirementSummary>();
  let maxLevel = 0;

  for (const req of requirementsList) {
    if (req.level > maxLevel) maxLevel = req.level;

    const existing = summaryMap.get(req.itemId);
    if (existing) {
      existing.totalGrossRequirement += req.grossRequirement;
      existing.totalEffectiveGrossRequirement += req.effectiveGrossRequirement;
      if (!existing.levelsFound.includes(req.level)) {
        existing.levelsFound.push(req.level);
      }
    } else {
      summaryMap.set(req.itemId, {
        itemId: req.itemId,
        itemCode: req.itemCode,
        itemName: req.itemName,
        itemType: req.itemType,
        unit: req.unit,
        totalGrossRequirement: req.grossRequirement,
        totalEffectiveGrossRequirement: req.effectiveGrossRequirement,
        levelsFound: [req.level],
      });
    }
  }

  const summary = Array.from(summaryMap.values()).sort((a, b) => {
    if (a.itemType === 'RAW_MATERIAL' && b.itemType !== 'RAW_MATERIAL') return -1;
    if (b.itemType === 'RAW_MATERIAL' && a.itemType !== 'RAW_MATERIAL') return 1;
    return a.itemCode.localeCompare(b.itemCode);
  });

  return { maxLevel, summary };
}

export class MrpService {
  /**
   * calculateMaterialRequirements
   * Primary path: Official ManufacturingOrder + Part + Bom + BomItem recursive multi-level explosion.
   * Fallback path (read-only compatibility): Deprecated WorkOrder + Item + BomComponent if no ManufacturingOrder matches.
   */
  public static async calculateMaterialRequirements(workOrderId: string): Promise<CalculateMrpResponse> {
    try {
      const prisma: any = testPrismaOverride || getPrismaClient();

      // 1. Primary official path: ManufacturingOrder + Part + Bom/BomItem
      const officialMo = prisma.manufacturingOrder?.findFirst
        ? await prisma.manufacturingOrder.findFirst({
            where: {
              OR: [{ id: workOrderId }, { moNumber: workOrderId }],
            },
            include: {
              part: { include: { unit: true } },
            },
          })
        : null;

      if (officialMo && officialMo.part) {
        const plannedQty = Number(officialMo.targetQty) || 0;
        const requirementsList: MaterialRequirementItem[] = [];

        const explodeOfficialLevel = async (
          parentPartId: string,
          parentPartCode: string,
          parentPartName: string,
          parentQuantity: number,
          currentLevel: number,
          visited = new Set<string>(),
        ): Promise<void> => {
          if (visited.has(parentPartId)) {
            console.warn(`[MrpService] Circular BOM dependency detected for Part ${parentPartCode}`);
            return;
          }
          visited.add(parentPartId);

          const activeBom = await prisma.bom.findFirst({
            where: { assemblyPartId: parentPartId, isActive: true },
            orderBy: { updatedAt: 'desc' },
            include: {
              items: {
                include: {
                  componentPart: { include: { unit: true } },
                },
              },
            },
          });

          const bomLines = (activeBom?.items || []).sort((a: any, b: any) =>
            String(a.componentPart?.partNumber || '').localeCompare(String(b.componentPart?.partNumber || '')),
          );

          for (const line of bomLines) {
            const compPart = line.componentPart;
            if (!compPart) continue;

            const factor = Number(line.quantityPerAssembly);
            if (!Number.isFinite(factor) || factor <= 0) {
              throw new Error(
                `مقدار مصرف نامعتبر (${String(line.quantityPerAssembly)}) در BOM برای قلم «${compPart.partNumber}» ثبت شده است.`,
              );
            }
            const scrapFactor = Number(line.scrapAllowancePercent ?? 0);
            if (!Number.isFinite(scrapFactor) || scrapFactor < 0 || scrapFactor > 100) {
              throw new Error(
                `درصد ضایعات نامعتبر (${String(line.scrapAllowancePercent)}) در BOM برای قلم «${compPart.partNumber}» ثبت شده است.`,
              );
            }

            const gross = parentQuantity * factor;
            const effectiveGross = Math.ceil(gross * (1 + scrapFactor / 100));

            requirementsList.push({
              itemId: compPart.id,
              itemCode: compPart.partNumber,
              itemName: compPart.name,
              itemType: String(compPart.category || line.componentType || 'SUB_COMPONENT'),
              unit: compPart.unit?.code || line.unit || 'PCS',
              level: currentLevel,
              quantityPerParent: factor,
              grossRequirement: gross,
              scrapAllowancePercent: scrapFactor,
              effectiveGrossRequirement: effectiveGross,
              parentItemId: parentPartId,
              parentItemCode: parentPartCode,
              parentItemName: parentPartName,
            });

            await explodeOfficialLevel(
              compPart.id,
              compPart.partNumber,
              compPart.name,
              effectiveGross,
              currentLevel + 1,
              new Set(visited),
            );
          }
        };

        await explodeOfficialLevel(
          officialMo.part.id,
          officialMo.part.partNumber,
          officialMo.part.name,
          plannedQty,
          1,
        );

        const { maxLevel, summary } = summarizeRequirements(requirementsList);

        return {
          success: true,
          workOrder: {
            id: officialMo.id,
            orderNumber: officialMo.moNumber,
            plannedQuantity: plannedQty,
            status: String(officialMo.status),
            item: {
              id: officialMo.part.id,
              code: officialMo.part.partNumber,
              name: officialMo.part.name,
              type: String(officialMo.part.category || 'FINISHED_GOOD'),
              unit: officialMo.part.unit?.code || 'PCS',
            },
          },
          totalComponentCount: requirementsList.length,
          maxBomLevel: maxLevel,
          requirements: requirementsList,
          summary,
        };
      }

      // 2. Read-only compatibility fallback for deprecated WorkOrder / Item / BomComponent
      const workOrder = prisma.workOrder?.findFirst
        ? await prisma.workOrder.findFirst({
            where: {
              OR: [{ id: workOrderId }, { orderNumber: workOrderId }],
              isDeleted: false,
            },
            include: {
              item: true,
            },
          })
        : null;

      if (!workOrder) {
        throw new Error(`دستور کار با شناسه یا شماره «${workOrderId}» در سیستم یافت نشد.`);
      }

      const plannedQty = Number(workOrder.plannedQuantity) || 0;
      const requirementsList: MaterialRequirementItem[] = [];

      async function explodeLegacyLevel(
        parentItemId: string,
        parentItemCode: string,
        parentItemName: string,
        parentQuantity: number,
        currentLevel: number,
        visited = new Set<string>(),
      ): Promise<void> {
        if (visited.has(parentItemId)) {
          console.warn(`[MrpService] Circular BOM dependency detected for Item ${parentItemCode}`);
          return;
        }
        visited.add(parentItemId);

        const bomLines = await prisma.bomComponent.findMany({
          where: {
            parentItemId,
            isDeleted: false,
          },
          include: {
            childItem: true,
          },
          orderBy: {
            childItem: {
              code: 'asc',
            },
          },
        });

        for (const line of bomLines) {
          const factor = Number(line.quantity);
          if (!Number.isFinite(factor) || factor <= 0) {
            throw new Error(
              `مقدار مصرف نامعتبر (${String(line.quantity)}) در BOM برای قلم «${line.childItem.code}» ثبت شده است.`,
            );
          }
          const scrapFactor = Number(line.scrapFactor ?? 0);
          if (!Number.isFinite(scrapFactor) || scrapFactor < 0 || scrapFactor > 100) {
            throw new Error(
              `درصد ضایعات نامعتبر (${String(line.scrapFactor)}) در BOM برای قلم «${line.childItem.code}» ثبت شده است.`,
            );
          }
          const gross = parentQuantity * factor;
          const effectiveGross = Math.ceil(gross * (1 + scrapFactor / 100));

          requirementsList.push({
            itemId: line.childItem.id,
            itemCode: line.childItem.code,
            itemName: line.childItem.name,
            itemType: line.childItem.type,
            unit: line.childItem.unit || 'PCS',
            level: currentLevel,
            quantityPerParent: factor,
            grossRequirement: gross,
            scrapAllowancePercent: scrapFactor,
            effectiveGrossRequirement: effectiveGross,
            parentItemId,
            parentItemCode,
            parentItemName,
          });

          await explodeLegacyLevel(
            line.childItem.id,
            line.childItem.code,
            line.childItem.name,
            effectiveGross,
            currentLevel + 1,
            new Set(visited),
          );
        }
      }

      await explodeLegacyLevel(
        workOrder.item.id,
        workOrder.item.code,
        workOrder.item.name,
        plannedQty,
        1,
      );

      const { maxLevel, summary } = summarizeRequirements(requirementsList);

      return {
        success: true,
        workOrder: {
          id: workOrder.id,
          orderNumber: workOrder.orderNumber,
          plannedQuantity: plannedQty,
          status: workOrder.status,
          item: {
            id: workOrder.item.id,
            code: workOrder.item.code,
            name: workOrder.item.name,
            type: workOrder.item.type,
            unit: workOrder.item.unit || 'PCS',
          },
        },
        totalComponentCount: requirementsList.length,
        maxBomLevel: maxLevel,
        requirements: requirementsList,
        summary,
      };
    } catch (err) {
      throw err instanceof Error
        ? err
        : new Error('خطا در محاسبه انفجار BOM دستور کار از پایگاه داده');
    }
  }
}
