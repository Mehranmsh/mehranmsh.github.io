const EXPECTED_RUNNER_NAME = "MEHRAN INTELLIGENCE private work-package runner";
const ALERT_TITLE = "[MEHRAN ALERT] Independent recovery required";

module.exports = async function superviseRunner({ run, repository, github, core, now = () => new Date() }) {
  if (!run || !Number.isInteger(run.id) || run.name !== EXPECTED_RUNNER_NAME ||
      run.head_branch !== "main" ||
      run.head_repository?.full_name !== repository.owner + "/" + repository.repo) {
    core.setFailed("Recovery supervisor rejected an unexpected runner event.");
    return "rejected";
  }

  const found = await github.rest.issues.listForRepo({
    ...repository, state: "open", per_page: 100
  });
  const alert = found.data.find(item => !item.pull_request && item.title === ALERT_TITLE);

  if (run.conclusion === "success") {
    if (alert) {
      await github.rest.issues.createComment({
        ...repository,
        issue_number: alert.number,
        body: [
          "RECOVERED: the private work-package runner completed successfully.",
          "",
          `- Run: ${run.html_url}`,
          `- Attempt: ${Number(run.run_attempt || 1)}`,
          `- Commit: ${String(run.head_sha || "").slice(0, 12)}`
        ].join("\n")
      });
      await github.rest.issues.update({
        ...repository, issue_number: alert.number, state: "closed"
      });
    }
    core.info("Runner succeeded; no recovery action is required.");
    return "healthy";
  }

  if (run.conclusion !== "failure") {
    core.info(`Conclusion ${String(run.conclusion)} is not retryable; no retry attempted.`);
    return "not-retryable";
  }

  const attempt = Number(run.run_attempt || 1);
  if (attempt < 2) {
    try {
      await github.request(
        "POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs",
        { owner: repository.owner, repo: repository.repo, run_id: run.id }
      );
      core.notice(`Requested the single permitted retry for runner ${run.id}.`);
      return "retry-requested";
    } catch (error) {
      core.warning("Bounded retry request failed; escalating to the owner.");
    }
  }

  const body = [
    "## Independent recovery could not restore the runner",
    "",
    `- Workflow: ${run.name}`,
    `- Conclusion: ${run.conclusion}`,
    `- Attempt: ${attempt}`,
    `- Commit: ${String(run.head_sha || "").slice(0, 12)}`,
    `- Failed run: ${run.html_url}`,
    `- Detected: ${now().toISOString()}`,
    "",
    "At most one automatic retry is permitted. Repeated failure is escalated instead of looping.",
    "This supervisor does not edit source code, production state, secrets, wallet data, or user records.",
    "It does not create patches, merge changes, deploy, or invoke AI."
  ].join("\n");

  const latest = await github.rest.issues.listForRepo({
    ...repository, state: "open", per_page: 100
  });
  const current = latest.data.find(item => !item.pull_request && item.title === ALERT_TITLE);
  if (current) {
    await github.rest.issues.update({
      ...repository, issue_number: current.number, body
    });
  } else {
    await github.rest.issues.create({
      ...repository, title: ALERT_TITLE, body
    });
  }
  core.setFailed("Runner failed after its one bounded retry; owner attention is required.");
  return "escalated";
};
