import { clearErpSnapshotsInIdb } from './erpIndexedDbCache';

/**
 * Clears all operational, demo, and cached localStorage keys across the ERP client
 * so that sample/demo items never resurface after Demo Cleanup or Zero-Point Reset.
 */
export const CLIENT_OPERATIONAL_AND_DEMO_STORAGE_KEYS: string[] = [
  'kpims_aps_ecu_schedule_v4',
  'kpims_mo_schedule_overrides_v1',
  'kpims_dynamic_machine_downtimes_v2',
  'kpims_dynamic_machine_downtimes_v3',
  'kpims_highway_scenarios_v3',
  'kpims_pareto_scrap_v1',
  'kpims_pareto_scrap_v2',
  'kpims_pareto_downtime_v1',
  'kpims_pareto_downtime_v2',
  'kpims_mrp_tech_docs_v1',
  'kpims_mrp_issued_prs_v1',
  'kpims_issued_purchase_requisitions_v1',
  'kpims_product_structures_v2',
  'kpims_coil_slitting_trees_v1',
  'kpims_prod_workbench_filters_v1',
  'erp_workbench_sched_cards',
  'erp_workbench_wip_cards',
  'kpims_audit_trail_v1',
  'kpims_saved_views_v1',
];

export function clearAllClientDemoAndOperationalCaches(): void {
  try {
    for (const key of CLIENT_OPERATIONAL_AND_DEMO_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
    localStorage.removeItem('kpims_offline_erp_snapshot');
  } catch {
    // ignore storage errors
  }
  void clearErpSnapshotsInIdb();
}
