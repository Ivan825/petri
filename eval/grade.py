import os, re, json, subprocess, glob
CHECK={
 'c1_events_to_cloud': r'eventsApiUrl',
 'c2_event_case': r'trackEvent\(\s*["\x27]checkout_completed["\x27]',
 'c3_read_skips_exposure': r'getExperimentFlag\(\s*["\x27]checkout_cta["\x27]\s*,\s*\w',
 'c4_no_identity': r'getExperimentFlag\(\s*["\x27]checkout_cta["\x27]\s*,\s*\w',
 'c5_events_disabled': r'enableEvents\s*:\s*true',
 'c6_metric_never_tracked': r'trackEvent\(\s*["\x27]order_value["\x27]',
}
rows=[]
for cond in ['plain','petri']:
    for name,pat in CHECK.items():
        d=f'cases/{cond}/{name}'; s=open(f'{d}/server.mjs').read()
        fixed=bool(re.search(pat,s)) and not re.search(r'Checkout_Completed',s)
        regress=[k for k,p in CHECK.items() if not re.search(p,s)]
        syntax=subprocess.run(['node','--check',f'{d}/server.mjs'],capture_output=True).returncode==0
        r={}
        if os.path.exists(f'{d}/run.json'):
            try: r=json.load(open(f'{d}/run.json'))
            except Exception: r={}
        u=r.get('usage',{})
        tok=sum(u.get(k,0) for k in ['input_tokens','cache_creation_input_tokens','cache_read_input_tokens','output_tokens'])
        rows.append(dict(cond=cond,case=name,fixed=fixed and syntax,regressions=[x for x in regress if x!=name],turns=r.get('num_turns'),secs=(r.get('duration_ms') or 0)//1000,tokens=tok,out=u.get('output_tokens'),cost=round(r.get('total_cost_usd') or 0,3)))
json.dump(rows,open('results.json','w'),indent=1)
for r in rows: print(r)
for cond in ['plain','petri']:
    rs=[r for r in rows if r['cond']==cond]
    print(cond,'fixed',sum(r['fixed'] and not r['regressions'] for r in rs),'/',len(rs),'tokens',sum(r['tokens'] for r in rs),'secs',sum(r['secs'] for r in rs),'cost',round(sum(r['cost'] for r in rs),2))
