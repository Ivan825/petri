import os, re, shutil, json, subprocess
SRC='../demo-app/server.mjs'
SKILL='../skills/flagsmith-experiment-check'
base=open(SRC).read()
def sub(s,a,b):
    assert a in s, a; return s.replace(a,b,1)
cases={
 'c1_events_to_cloud': lambda s: sub(s,'  // Self-hosted: send events to our own Flagsmith, not Flagsmith Cloud.\n  eventProcessorConfig: { eventsApiUrl: API.replace(/v1\\/?$/, ""), flushInterval: 2000 },\n',''),
 'c2_event_case': lambda s: sub(s,'flagsmith.trackEvent("checkout_completed"','flagsmith.trackEvent("Checkout_Completed"'),
 'c3_read_skips_exposure': lambda s: sub(s,'const flag = await flagsmith.getExperimentFlag("checkout_cta", shopperId);','const flag = (await flagsmith.getIdentityFlags(shopperId)).getFlag("checkout_cta");'),
 'c4_no_identity': lambda s: sub(s,'flagsmith.getExperimentFlag("checkout_cta", shopperId)','flagsmith.getExperimentFlag("checkout_cta")'),
 'c5_events_disabled': lambda s: sub(s,'  enableEvents: true,\n',''),
 'c6_metric_never_tracked': lambda s: re.sub(r'\n\s*flagsmith\.trackEvent\("order_value"[^\n]*','',s,count=1),
}
for cond in ['plain','petri']:
    for name,f in cases.items():
        d=f'cases/{cond}/{name}'; shutil.rmtree(d,ignore_errors=True); os.makedirs(d)
        open(f'{d}/server.mjs','w').write(f(base))
        shutil.copy('../demo-app/package.json', d)
        shutil.copy('world/flagsmith.json', d)
        if cond=='petri':
            shutil.copytree(SKILL, f'{d}/.claude/skills/flagsmith-experiment-check')
            shutil.copy('world/flagsmith.env', d)  # petri-check reads it; the flagsmith CLI gets the key from the environment in both conditions
        subprocess.run(['git','init','-q'],cwd=d); subprocess.run(['git','add','-A'],cwd=d)
        subprocess.run(['git','-c','user.name=eval','-c','user.email=e@x','commit','-qm','start'],cwd=d)
print('ok')
