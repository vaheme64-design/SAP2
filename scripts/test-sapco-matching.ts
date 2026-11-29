import assert from 'node:assert/strict';
import { evaluateSapcoCoilIssueLineMatch } from '../src/components/SapcoMaterialsView';

function runSapcoMatchingTests() {
  const results: Array<{ id: number; title: string; status: 'PASS' }> = [];

  // Scenario 1: تطبیق صحیح با physicalCoilId، با وجود تفاوت lotNumber
  {
    const res = evaluateSapcoCoilIssueLineMatch({
      coilId: 'SAPCO-REC-01',
      coilSerial: 'CP-1403-1001',
      matchedPhysical: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        coilId: 'COIL-1403-0101',
        coilPackNumber: 'CP-1403-1001',
      },
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
      linePhysicalCoilId: '550e8400-e29b-41d4-a716-446655440000',
      lineLotNumber: 'MLOT-1403-DIFF-99',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(res.matched, true, 'Scenario 1: Expected match via physicalCoilId despite different lotNumber');
    assert.equal(res.matchedByExplicitId, true);
    assert.equal(res.matchedByPhysicalCoilId, true);
    assert.equal(res.reason, 'MATCHED_BY_EXPLICIT_COIL_ID');
    results.push({
      id: 1,
      title: 'تطبیق صحیح با physicalCoilId، با وجود تفاوت lotNumber',
      status: 'PASS',
    });
  }

  // Scenario 2: تطبیق صحیح با coilId، با وجود تفاوت lotNumber
  {
    const res = evaluateSapcoCoilIssueLineMatch({
      coilId: 'SAPCO-REC-01',
      coilSerial: 'CP-1403-1001',
      matchedPhysical: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        coilId: 'COIL-1403-0101',
        coilPackNumber: 'CP-1403-1001',
      },
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
      lineCoilId: 'coil-1403-0101',
      lineLotNumber: 'MLOT-1403-DIFF-99',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(res.matched, true, 'Scenario 2: Expected match via coilId despite different lotNumber');
    assert.equal(res.matchedByExplicitId, true);
    assert.equal(res.matchedByCoilId, true);
    assert.equal(res.reason, 'MATCHED_BY_EXPLICIT_COIL_ID');
    results.push({
      id: 2,
      title: 'تطبیق صحیح با coilId، با وجود تفاوت lotNumber',
      status: 'PASS',
    });
  }

  // Scenario 3: تطبیق صحیح با coilPackNumber، با وجود تفاوت lotNumber
  {
    const res = evaluateSapcoCoilIssueLineMatch({
      coilId: 'COIL-1403-0101',
      coilSerial: 'CP-1403-1001',
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
      lineCoilPackNumber: 'cp-1403-1001',
      lineLotNumber: 'MLOT-1403-DIFF-99',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(res.matched, true, 'Scenario 3: Expected match via coilPackNumber despite different lotNumber');
    assert.equal(res.matchedByExplicitId, true);
    assert.equal(res.matchedByCoilPackNumber, true);
    assert.equal(res.reason, 'MATCHED_BY_EXPLICIT_COIL_ID');
    results.push({
      id: 3,
      title: 'تطبیق صحیح با coilPackNumber، با وجود تفاوت lotNumber',
      status: 'PASS',
    });
  }

  // Scenario 4: رد شناسه صریح متعلق به کلاف دیگر، حتی با ذوب و کد قطعه یکسان
  {
    const baseTarget = {
      physicalCoilId: 'PC-UUID-01',
      coilId: 'COIL-1403-0101',
      coilSerial: 'CP-1403-1001',
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
    };

    const byOtherPhysId = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      linePhysicalCoilId: 'PC-UUID-02',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(byOtherPhysId.matched, false, 'Scenario 4a: Other physicalCoilId must be rejected despite same heat & part');
    assert.equal(byOtherPhysId.reason, 'REJECTED_EXPLICIT_ID_CONFLICT');

    const byOtherCoilId = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineCoilId: 'COIL-1403-0202',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(byOtherCoilId.matched, false, 'Scenario 4b: Other coilId must be rejected despite same heat & part');
    assert.equal(byOtherCoilId.reason, 'REJECTED_EXPLICIT_ID_CONFLICT');

    const byOtherPackNo = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineCoilPackNumber: 'CP-1403-2002',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(byOtherPackNo.matched, false, 'Scenario 4c: Other coilPackNumber must be rejected despite same heat & part');
    assert.equal(byOtherPackNo.reason, 'REJECTED_EXPLICIT_ID_CONFLICT');

    results.push({
      id: 4,
      title: 'رد شناسه صریح متعلق به کلاف دیگر، حتی با ذوب و کد قطعه یکسان',
      status: 'PASS',
    });
  }

  // Scenario 5: رد داده‌ای که شناسه‌های صریح آن با یکدیگر تناقض دارند (و عدم مقایسه شناسه‌های ناهم‌نوع)
  {
    const baseTarget = {
      physicalCoilId: 'PC-UUID-01',
      coilId: 'COIL-1403-0101',
      coilSerial: 'CP-1403-1001',
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
    };

    // coilId matches Coil 1, but coilPackNumber belongs to Coil 2
    const contradictoryCoilAndPack = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineCoilId: 'COIL-1403-0101',
      lineCoilPackNumber: 'CP-1403-2002',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(contradictoryCoilAndPack.matched, false, 'Scenario 5a: Contradictory coilId and coilPackNumber must be rejected');
    assert.equal(contradictoryCoilAndPack.hasContradictoryExplicitIds, true);
    assert.equal(contradictoryCoilAndPack.reason, 'REJECTED_CONTRADICTORY_EXPLICIT_IDS');

    // physicalCoilId matches Coil 1, but coilId belongs to Coil 2
    const contradictoryPhysAndCoil = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      linePhysicalCoilId: 'PC-UUID-01',
      lineCoilId: 'COIL-1403-0202',
    });
    assert.equal(contradictoryPhysAndCoil.matched, false, 'Scenario 5b: Contradictory physicalCoilId and coilId must be rejected');
    assert.equal(contradictoryPhysAndCoil.hasContradictoryExplicitIds, true);
    assert.equal(contradictoryPhysAndCoil.reason, 'REJECTED_CONTRADICTORY_EXPLICIT_IDS');

    // Cross-type check (Rule 4): passing coilPackNumber inside linePhysicalCoilId or lineCoilId must NOT match
    const crossTypeMismatch = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      linePhysicalCoilId: 'CP-1403-1001',
    });
    assert.equal(crossTypeMismatch.matched, false, 'Scenario 5c: Different semantic identifier types must never cross-match');
    assert.equal(crossTypeMismatch.reason, 'REJECTED_EXPLICIT_ID_CONFLICT');

    results.push({
      id: 5,
      title: 'رد داده‌ای که شناسه‌های صریح آن با یکدیگر تناقض دارند',
      status: 'PASS',
    });
  }

  // Scenario 6: تطبیق از طریق lotNumber فقط وقتی که با شناسه معتبر کلاف هدف منطبق است
  {
    const baseTarget = {
      physicalCoilId: 'PC-UUID-01',
      coilId: 'COIL-1403-0101',
      coilSerial: 'CP-1403-1001',
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
      knownOtherCoilIdentifiers: ['COIL-1403-0202', 'CP-1403-2002'],
    };

    const matchByLotPack = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineLotNumber: 'cp-1403-1001',
    });
    assert.equal(matchByLotPack.matched, true, 'Scenario 6a: lotNumber matching target coilPackNumber must match');
    assert.equal(matchByLotPack.matchedByLotNumber, true);
    assert.equal(matchByLotPack.reason, 'MATCHED_BY_LOT_COIL_IDENTIFIER');

    const matchByLotCoilId = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineLotNumber: 'coil-1403-0101',
    });
    assert.equal(matchByLotCoilId.matched, true, 'Scenario 6b: lotNumber matching target coilId must match');
    assert.equal(matchByLotCoilId.matchedByLotNumber, true);
    assert.equal(matchByLotCoilId.reason, 'MATCHED_BY_LOT_COIL_IDENTIFIER');

    // Known other coil identifier in lotNumber must be rejected as REJECTED_KNOWN_OTHER_COIL_LOT
    const rejectKnownOtherLot = evaluateSapcoCoilIssueLineMatch({
      ...baseTarget,
      lineLotNumber: 'CP-1403-2002',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(rejectKnownOtherLot.matched, false, 'Scenario 6c: lotNumber matching another known coil must be rejected');
    assert.equal(rejectKnownOtherLot.reason, 'REJECTED_KNOWN_OTHER_COIL_LOT');

    results.push({
      id: 6,
      title: 'تطبیق از طریق lotNumber فقط وقتی که با شناسه معتبر کلاف هدف منطبق است',
      status: 'PASS',
    });
  }

  // Scenario 7: رد تطبیق حدسی برای lotNumber ناشناخته
  {
    const res = evaluateSapcoCoilIssueLineMatch({
      physicalCoilId: 'PC-UUID-01',
      coilId: 'COIL-1403-0101',
      coilSerial: 'CP-1403-1001',
      verifiedHeatNumber: 'HT-8801',
      partCode: 'RM-ST14-120',
      knownOtherCoilIdentifiers: ['COIL-1403-0202', 'CP-1403-2002'],
      lineLotNumber: 'MLOT-GENERAL-1403-77',
      lineHeatNumber: 'HT-8801',
      linePartCode: 'RM-ST14-120',
    });
    assert.equal(res.matched, false, 'Scenario 7: Unknown lotNumber must not be speculatively matched by heat and part');
    assert.equal(res.matchedByHeatAndPart, false);
    assert.equal(
      res.reason,
      'UNVERIFIED_UNKNOWN_LOT_NUMBER',
      'Scenario 7: Unknown lotNumber must be reported as UNVERIFIED_UNKNOWN_LOT_NUMBER, not falsely claimed as another coil ID'
    );
    results.push({
      id: 7,
      title: 'رد تطبیق حدسی برای lotNumber ناشناخته',
      status: 'PASS',
    });
  }

  // Scenario 8: جلوگیری از تطبیق اشتباه در ذوب مشترک چند کلاف
  {
    const sharedHeat = 'HT-SHARED-9900';
    const sharedPart = 'RM-ST14-120';

    const coilA = {
      physicalCoilId: 'PC-UUID-A',
      coilId: 'COIL-1403-A',
      coilSerial: 'CP-1403-A',
      verifiedHeatNumber: sharedHeat,
      partCode: sharedPart,
      knownOtherCoilIdentifiers: ['PC-UUID-B', 'COIL-1403-B', 'CP-1403-B'],
    };
    const coilB = {
      physicalCoilId: 'PC-UUID-B',
      coilId: 'COIL-1403-B',
      coilSerial: 'CP-1403-B',
      verifiedHeatNumber: sharedHeat,
      partCode: sharedPart,
      knownOtherCoilIdentifiers: ['PC-UUID-A', 'COIL-1403-A', 'CP-1403-A'],
    };

    // 8a: Issue line with only shared heat + part and no coil identifier -> must NOT match either coil
    const heatOnlyForA = evaluateSapcoCoilIssueLineMatch({
      ...coilA,
      lineLotNumber: null,
      lineHeatNumber: sharedHeat,
      linePartCode: sharedPart,
    });
    const heatOnlyForB = evaluateSapcoCoilIssueLineMatch({
      ...coilB,
      lineLotNumber: null,
      lineHeatNumber: sharedHeat,
      linePartCode: sharedPart,
    });
    assert.equal(heatOnlyForA.matched, false, 'Scenario 8a: Shared heat without coil identifier must not match Coil A');
    assert.equal(heatOnlyForA.reason, 'UNVERIFIED_NO_COIL_IDENTIFIER');
    assert.equal(heatOnlyForB.matched, false, 'Scenario 8a: Shared heat without coil identifier must not match Coil B');
    assert.equal(heatOnlyForB.reason, 'UNVERIFIED_NO_COIL_IDENTIFIER');

    // 8b: Issue line explicitly for Coil B in shared heat -> matches Coil B only, rejects Coil A
    const coilBIssueOnA = evaluateSapcoCoilIssueLineMatch({
      ...coilA,
      lineCoilId: 'COIL-1403-B',
      lineHeatNumber: sharedHeat,
      linePartCode: sharedPart,
    });
    const coilBIssueOnB = evaluateSapcoCoilIssueLineMatch({
      ...coilB,
      lineCoilId: 'COIL-1403-B',
      lineHeatNumber: sharedHeat,
      linePartCode: sharedPart,
    });
    assert.equal(coilBIssueOnA.matched, false, 'Scenario 8b: Coil B issue in shared heat must not match Coil A');
    assert.equal(coilBIssueOnA.reason, 'REJECTED_EXPLICIT_ID_CONFLICT');
    assert.equal(coilBIssueOnB.matched, true, 'Scenario 8b: Coil B issue in shared heat must match Coil B');

    results.push({
      id: 8,
      title: 'جلوگیری از تطبیق اشتباه در ذوب مشترک چند کلاف',
      status: 'PASS',
    });
  }

  for (const r of results) {
    console.log(`[Scenario ${r.id}] ${r.status} — ${r.title}`);
  }
  console.log(`PASS: All ${results.length}/8 SAPCO coil identity matching test scenarios passed.`);
}

runSapcoMatchingTests();

