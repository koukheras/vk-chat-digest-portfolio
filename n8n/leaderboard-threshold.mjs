// Validation for the native Data Table's Number column (it has no Integer type).
export function leaderboardThreshold(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 200;
}

export function withLeaderboardThreshold(jsCode) {
  const marker = "      if (batch.message_count < 200) return skip('BELOW_THRESHOLD');";
  const counted = "      if (base.top_talkers_total < 200) return skip('BELOW_THRESHOLD');";
  if (jsCode.split(marker).length !== 2 || jsCode.split(counted).length !== 2) throw Error('VCD53_PREPARE_BASELINE_DRIFT');
  return leaderboardThreshold.toString() + '\n' + jsCode
    .replace(marker, "      const minMessages = leaderboardThreshold(config.min_messages_for_leaderboard);\n" + marker.replace('< 200', '< minMessages'))
    .replace(counted, counted.replace('< 200', '< minMessages') + "\n      if (counts.size === 0) return skip('EMPTY_LEADERBOARD');");
}
