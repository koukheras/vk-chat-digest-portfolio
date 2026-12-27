#!/usr/bin/env python3
"""Materialize source templates into a separate private, untracked working directory."""
import argparse,pathlib,json,re,sys
p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('mapping');p.add_argument('output');a=p.parse_args()
src=pathlib.Path(a.source).resolve();out=pathlib.Path(a.output).resolve();mp=pathlib.Path(a.mapping).resolve()
if out==src or src in out.parents or (out.exists() and any(out.iterdir())):raise SystemExit('Choose a new private output outside the source tree')
if src in mp.parents:raise SystemExit('Runtime map must be outside source tree')
mapping=json.loads(mp.read_text(encoding='utf-8'));rx=re.compile(r'__RUNTIME_[A-Z]+_[0-9]+__')
def subst(s):return rx.sub(lambda m:mapping[m.group(0)],s)
def walk(x):
 if isinstance(x,dict):
  if set(x)=={'$runtimeInteger'}:return int(mapping[x['$runtimeInteger']])
  return {k:walk(v) for k,v in x.items()}
 if isinstance(x,list):return [walk(v) for v in x]
 if isinstance(x,str):return subst(x)
 return x
for f in src.rglob('*'):
 if not f.is_file() or f.is_symlink():continue
 rel=f.relative_to(src)
 if any(part in ('.git','node_modules','private','private-mapping','.local','build') for part in rel.parts) or rel.name=='runtime-map.example.json':continue
 data=f.read_text(encoding='utf-8')
 if f.suffix=='.json' and '$runtimeInteger' in data:
  data=json.dumps(walk(json.loads(data)),ensure_ascii=False,indent=2)+'\n'
 else:data=subst(data)
 target=out/rel;target.parent.mkdir(parents=True,exist_ok=True);target.write_text(data,encoding='utf-8',newline='')
print('Materialized source in private workspace')