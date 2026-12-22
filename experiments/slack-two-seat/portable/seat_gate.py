"""OAA_SYNTHETIC_ONLY: transactional dispatch fence for two lab seats.

Keep DB and trusted pin collector outside workloads. Not authentication, an
OpenClaw plugin, or an atomic transaction with external I/O. On uncertain send
never retry. Revoke blocks new release decisions, not already released bytes.
"""
from dataclasses import dataclass, asdict
import json
from pathlib import Path
import re
import sqlite3

SCOPE = 'OAA_SYNTHETIC_ONLY'

class Denied(Exception):
    pass

def need(ok):
    if not ok:
        raise Denied('stale, duplicate or unverified seat')

def hex64(x):
    return type(x) is str and re.fullmatch('[0-9a-f]{64}', x) is not None

@dataclass(frozen=True, slots=True)
class Pin:
    seat: str
    principal: str
    generation: int
    sandbox: str
    workload: str
    supervisor: str
    policy: str
    image: str
    mounts: str

    def encode(self):
        need(type(self.seat) is str and re.fullmatch('[A-Z]', self.seat))
        need(type(self.generation) is int and 0 < self.generation < 2**63)
        need(type(self.sandbox) is str and re.fullmatch('[a-zA-Z0-9_-]{8,100}', self.sandbox))
        need(all(hex64(x) for x in (self.principal,self.workload,self.supervisor,self.policy,self.image,self.mounts)))
        need(self.workload != self.supervisor)
        return json.dumps(asdict(self),sort_keys=True,separators=(',',':'))

class Gate:
    def __init__(self, file, *, create=False):
        path=Path(file).resolve()
        if create:
            path.touch(mode=0o600,exist_ok=False)
        self.db=sqlite3.connect(path.as_uri()+'?mode=rw',uri=True,timeout=4,isolation_level='IMMEDIATE')
        self.db.execute('PRAGMA synchronous=FULL')
        if create:
            self.db.executescript('''BEGIN IMMEDIATE;
            CREATE TABLE roster(seat TEXT PRIMARY KEY,principal TEXT UNIQUE NOT NULL,
              generation INTEGER NOT NULL,pin TEXT NOT NULL,active INTEGER NOT NULL);
            CREATE TABLE events(event TEXT PRIMARY KEY,pin TEXT NOT NULL,stream TEXT UNIQUE NOT NULL,
              state TEXT NOT NULL, digest TEXT);
            PRAGMA user_version=1; COMMIT;''')
        need(self.db.execute('PRAGMA user_version').fetchone()==(1,))

    def close(self):
        self.db.close()

    def activate(self,pin):
        need(type(pin) is Pin)
        value=pin.encode()
        with self.db as c:
            c.execute('BEGIN IMMEDIATE')
            prev=c.execute('SELECT principal,generation,active FROM roster WHERE seat=?',(pin.seat,)).fetchone()
            need(prev==(pin.principal,pin.generation-1,0) if prev else pin.generation==1)
            for (old,) in c.execute('SELECT pin FROM roster'):
                item=json.loads(old)
                need(item['sandbox']!=pin.sandbox and not {pin.workload,pin.supervisor}&{item['workload'],item['supervisor']})
            c.execute('INSERT INTO roster VALUES(?,?,?,?,1) ON CONFLICT(seat) DO UPDATE SET generation=excluded.generation,pin=excluded.pin,active=1', (pin.seat,pin.principal,pin.generation,value))

    def suspend(self,pin):
        need(type(pin) is Pin)
        value=pin.encode()
        with self.db as c:
            need(c.execute('UPDATE roster SET active=0 WHERE pin=? AND active=1',(value,)).rowcount==1)
            c.execute("UPDATE events SET state='revoked' WHERE pin=? AND state='pending'",(value,))

    def reserve(self,pin,event,stream):
        need(type(pin) is Pin and type(event) is str and re.fullmatch('Ev[A-Z0-9]{8,18}',event) and hex64(stream))
        value=pin.encode()
        with self.db as c:
            c.execute('BEGIN IMMEDIATE')
            valid=c.execute('SELECT 1 FROM roster WHERE pin=? AND active=1',(value,)).fetchone() is not None
            need(c.execute('INSERT OR IGNORE INTO events VALUES(?,?,?,?,NULL)',(event,value,stream,'pending' if valid else 'denied')).rowcount==1)
        need(valid)

    def release(self,observed,event,stream,digest):
        need(type(observed) is Pin and hex64(stream) and hex64(digest) and type(event) is str)
        value=observed.encode()
        with self.db as c:
            n=c.execute('''UPDATE events SET state='spent',digest=? WHERE event=? AND pin=? AND stream=?
                AND state='pending' AND EXISTS (SELECT 1 FROM roster WHERE pin=? AND active=1)''',
                (digest,event,value,stream,value)).rowcount
            if not n:
                c.execute("UPDATE events SET state='blocked' WHERE event=? AND state='pending'",(event,))
        need(n==1)
