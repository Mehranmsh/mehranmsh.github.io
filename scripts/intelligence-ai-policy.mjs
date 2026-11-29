export function isAutomaticIntelligenceAIEnabled(env) {
  return env?.MEHRAN_INTELLIGENCE_AI_AUTOMATIC_ENABLED === "true";
}

export function areAutomaticIntelligenceAIPatchTasksEnabled(env) {
  return env?.MEHRAN_INTELLIGENCE_AI_TASKS_ENABLED === "true" &&
    isAutomaticIntelligenceAIEnabled(env);
}
