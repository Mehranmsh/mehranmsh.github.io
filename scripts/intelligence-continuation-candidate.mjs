export function countEligibleIntelligenceTasks(snapshot) {
  if (snapshot?.readOnly !== true || !Array.isArray(snapshot.taskEligibility)) return 0;
  return snapshot.taskEligibility.reduce((sum, row) => {
    if (row?.eligibility !== "eligible") return sum;
    const count = Number.isSafeInteger(row?.taskCount) ? row.taskCount : row?.count;
    return Number.isSafeInteger(count) && count > 0 ? sum + count : sum;
  }, 0);
}

export function shouldContinueIntelligenceMission({
  executionBudgetCandidate = false,
  claimedTaskCount = 0,
  postFinalizationEligibleTaskCount = 0
} = {}) {
  const processedTasks = Number.isSafeInteger(claimedTaskCount) && claimedTaskCount > 0;
  return executionBudgetCandidate === true ||
    (processedTasks &&
      Number.isSafeInteger(postFinalizationEligibleTaskCount) &&
      postFinalizationEligibleTaskCount > 0);
}
