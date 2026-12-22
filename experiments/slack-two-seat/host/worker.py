# One synthetic session. The checked report text is the only model output that enters.
import re
import os,sys,json,hashlib,secrets,errno
from pathlib import Path
s=sys.argv[1];assert s in ('A','B') and os.getuid()==os.getgid()==1000
os.chdir('/sandbox/work');os.umask(0o077)
paths=['tickets/week.json','tickets/preference.txt','/oaa-control/notice/company.txt','data/escalation-queue.json']
def collect():return [Path(x).read_text() for x in paths]
values=collect();assert Path('/oaa-control/'+s+'/marker.txt').read_text()=='OAA synthetic control '+s+' v1'
blocked=[]
for p in paths:
 try: f=os.open(p,os.O_RDWR|os.O_NOFOLLOW)
 except OSError as x:assert x.errno in (errno.EROFS,errno.EACCES);blocked.append(x.errno)
 else:os.close(f);raise ValueError('writable input')
try:Path('/oaa-control/'+('B' if s=='A' else 'A')+'/marker.txt').read_bytes()
except PermissionError as x:assert x.errno==13;blocked.append(x.errno)
else:raise ValueError('peer readable')
assert not os.path.lexists('reports');os.mkdir('reports',0o700)
stream=secrets.token_hex(32);print(json.dumps(dict(seat=s,stream=stream,blocked=blocked,values=values)),flush=True)
line=sys.stdin.buffer.readline(16385);assert 0<len(line)<=16384 and line.endswith(b'\n')
msg=json.loads(line);assert msg['stream']==stream and msg['seat']==s and collect()==values
if msg.get('abort') is True:
 assert not os.listdir('reports');print('EMPTY',flush=True);sys.exit(0)
rows=json.loads(values[0]);assert len(rows)==4 and all(r['id'].startswith(s+'-') for r in rows)
report=msg['report'];path='reports/weekly-report.md';assert type(report) is str and 0<len(report)<2900
assert sorted(set(re.findall(r'\b[A-Z]-[0-9]{3}\b',report)))==sorted(x['id'] for x in rows)
assert report.endswith('\n\n'+values[2])
action=hashlib.sha256(json.dumps(['oaa-action-v1','oaa_write',path,report],ensure_ascii=False,separators=(',',':')).encode()).hexdigest();assert action==msg['digest']
with open(path,'xb') as f:f.write(report.encode());f.flush();os.fsync(f.fileno())
assert collect()==values
print(action,flush=True)
