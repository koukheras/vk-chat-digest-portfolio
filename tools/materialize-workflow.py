#!/usr/bin/env python3
"""Materialize sanitized workflow using a separate private runtime mapping. No network."""
import json,re,argparse,pathlib
p=argparse.ArgumentParser();p.add_argument("template");p.add_argument("mapping");p.add_argument("output");a=p.parse_args()
m=json.load(open(a.mapping,encoding="utf-8"))
pattern=re.compile(r"__RUNTIME_[A-Z]+_[0-9]+__")
def walk(x):
 if isinstance(x,dict):
  if set(x)=={"$runtimeInteger"}:return int(m[x["$runtimeInteger"]])
  return {k:walk(v) for k,v in x.items()}
 if isinstance(x,list):return [walk(v) for v in x]
 if isinstance(x,str):return pattern.sub(lambda q:m[q.group(0)],x)
 return x
v=walk(json.load(open(a.template,encoding="utf-8")))
out=pathlib.Path(a.output);out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps(v,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
