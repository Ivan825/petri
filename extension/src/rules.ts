// One-line summaries of the 16 diagnostics, for terse outputs (MCP, --format brief).
export const RULES: Record<string, string> = {
  PETRI001: "A flag read uses a name that doesn't exist in the project, so it always returns the SDK default.",
  PETRI002: "trackEvent sends a name that no metric listens for (often a case mismatch), so it is never counted.",
  PETRI003: "A running experiment's metric counts an event that nothing in the code sends, so it reads 0 for every arm.",
  PETRI004: "A multivariate variant has no key, so exposures can't be matched to a variant.",
  PETRI005: "Code reads a flag that is in a running experiment without sending an exposure, so those users aren't counted.",
  PETRI006: "getExperimentFlag is called without an identity (server) or without identify() (client), so nobody is enrolled.",
  PETRI007: "The SDK is initialised without enableEvents: true, so exposures and events are dropped.",
  PETRI008: "A server SDK never flushes or closes, so the last batch of events is lost on exit.",
  PETRI009: "Results contain an arm that isn't a variant key: exposures were sent with the served value. The comparison is skewed.",
  PETRI010: "The experiment is finished; the losing code path is dead code.",
  PETRI011: "The environment has no event storage, so events are rejected (404) and the experiment never gets results.",
  PETRI012: "A self-hosted SDK sends events to Flagsmith Cloud because eventsApiUrl isn't set; the experiment gets no data and nothing errors.",
  PETRI013: "Treatment changed while the experiment runs: a code path serving it, or its variants, split or metrics in Flagsmith, differ from petri.lock.json. The results mix two treatments.",
  PETRI014: "A conversion is tracked under a different identity than the exposure (user.email vs user.id), so it is never joined to an arm.",
  PETRI015: "A new random identity on every call (randomUUID(), Math.random()…): each visit is a new user, enrolment repeats and conversions don't join.",
  PETRI016: "The installed Flagsmith SDK predates the experiment API (@flagsmith/nodejs < 9.1, @flagsmith/flagsmith < 12.1, or a legacy package): nothing is recorded.",
};
