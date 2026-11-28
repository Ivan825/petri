// Pure: what a rehearsal recount mismatch most likely means.

/** What a recount mismatch most likely means, pointing at the rules that catch it. */
export function recountHints(visits: number, enrolled: number, conversions: number, converted: number): string[] {
  const hints: string[] = [];
  if (enrolled === 0) hints.push("No enrolments arrived: exposures aren't sent or don't reach this Flagsmith (PETRI012 events to Cloud, PETRI007 events off, PETRI005/006 no exposure or identity, PETRI011 no event storage). Run `petri-check .`.");
  else if (enrolled < visits) hints.push(`${visits - enrolled} enrolments missing: some visits weren't exposed (a cached page, PETRI017; or reads that skip the exposure, PETRI005).`);
  else if (enrolled > visits) hints.push("More enrolments than visits: other traffic in this environment, or a new identity per request (PETRI015).");
  if (enrolled > 0 && converted < conversions) hints.push(`${conversions - converted} of ${conversions} conversions missing: events aren't sent or counted on some path (a route without trackEvent; a name mismatch, PETRI002; a different identity, PETRI014; lost before flush, PETRI008/PETRI018).`);
  return hints;
}
