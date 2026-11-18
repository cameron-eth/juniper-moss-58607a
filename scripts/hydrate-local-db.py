import os, pathlib, concurrent.futures, sys
root=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else 'data/live')
paths=[p for p in root.rglob('*') if p.is_file() and p.stat().st_flags & 0x40000000]
print('Offloaded files:',len(paths),flush=True)
def read(p):
 try:
  with p.open('rb') as f:f.read(1)
  return not bool(p.stat().st_flags & 0x40000000)
 except OSError:return False
with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
 n=0
 for i,ok in enumerate(pool.map(read,paths)):
  n+=ok
  if i%100==0:print('Read attempts',i+1,'locally available',n,flush=True)
print('Locally available after read:',n,'of',len(paths),flush=True)
