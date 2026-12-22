"""OAA_SYNTHETIC_ONLY: operator-side read decisions for a fresh lab ledger.

Bind the channel to a trusted Pin/event/stream outside the tool. Never trust
identity or a physical file name from the caller. SQLite orders decisions,
not external I/O. Already released content cannot be recalled.
"""
from dataclasses import dataclass
from hashlib import sha256
import re
import sqlite3

from seat_gate import Gate, Pin, SCOPE, Denied, hex64, need

PATHS = ('tickets/week.json', 'tickets/preference.txt', 'tickets/company.txt')


@dataclass(frozen=True, slots=True)
class Channel:
    pin: Pin
    event: str
    stream: str

    def binding(self):
        need(type(self.pin) is Pin and self.pin.sandbox.startswith('synthetic-'))
        need(type(self.event) is str and re.fullmatch(r'Ev[A-Z0-9]{8,18}', self.event))
        need(hex64(self.stream))
        return self.event, self.stream, self.pin.encode()


class ReadGate(Gate):
    """Never migrates a pre-existing R10 database. One connection per operator."""
    def __init__(self, file, *, create=False):
        super().__init__(file, create=create)
        try:
            if create:
                self.db.executescript('''BEGIN IMMEDIATE;
                CREATE TABLE read_scope(scope TEXT PRIMARY KEY);
                INSERT INTO read_scope VALUES ('OAA_SYNTHETIC_ONLY');
                CREATE TABLE calls(event TEXT NOT NULL, seq INTEGER NOT NULL,
                    call TEXT NOT NULL, path TEXT NOT NULL, state TEXT NOT NULL,
                    digest TEXT, PRIMARY KEY(event,seq), UNIQUE(event,call));
                CREATE TABLE used_ids(resource TEXT PRIMARY KEY);
                CREATE TRIGGER remember_pin AFTER INSERT ON roster BEGIN
                    INSERT INTO used_ids VALUES(json_extract(NEW.pin,'$.sandbox')),
                        (json_extract(NEW.pin,'$.workload')),(json_extract(NEW.pin,'$.supervisor'));
                END;
                CREATE TRIGGER remember_reactivation AFTER UPDATE OF pin ON roster BEGIN
                    INSERT INTO used_ids VALUES(json_extract(NEW.pin,'$.sandbox')),
                        (json_extract(NEW.pin,'$.workload')),(json_extract(NEW.pin,'$.supervisor'));
                END;
                CREATE TRIGGER stop_reads AFTER UPDATE OF state ON events
                  WHEN NEW.state!='pending' BEGIN
                    UPDATE calls SET state='withheld' WHERE event=NEW.event AND state='reading';
                END;
                COMMIT;''')
            need(self.db.execute('SELECT scope FROM read_scope').fetchall() == [(SCOPE,)])
        except Exception:
            self.close()
            raise

    def activate(self, pin):
        need(type(pin) is Pin and type(pin.sandbox) is str and pin.sandbox.startswith('synthetic-'))
        try:
            super().activate(pin)
        except sqlite3.IntegrityError as exc:
            raise Denied('retired or duplicate binding') from exc

    @staticmethod
    def _current(db, channel):
        need(type(channel) is Channel)
        need(db.execute('''SELECT 1 FROM events e JOIN roster r ON e.pin=r.pin
            WHERE e.event=? AND e.stream=? AND e.pin=? AND e.state='pending'
            AND r.active=1''', channel.binding()).fetchone() == (1,))

    def _begin(self, channel, call, path):
        need(type(call) is str and re.fullmatch(r'[A-Za-z0-9_-]{8,96}', call))
        need(type(path) is str and path in PATHS)
        with self.db as db:
            db.execute('BEGIN IMMEDIATE')
            self._current(db, channel)
            prior = db.execute('SELECT path,state FROM calls WHERE event=? ORDER BY seq',
                               (channel.event,)).fetchall()
            seq = PATHS.index(path)
            need(prior == [(p, 'released') for p in PATHS[:seq]])
            need(db.execute('''INSERT OR IGNORE INTO calls
                VALUES(?,?,?,?,'reading',NULL)''', (channel.event,seq,call,path)).rowcount == 1)

    def read(self, channel, call, path, *, observe, fetch, expected):
        """Trusted callbacks only. No retry after a crash, drift or uncertain read."""
        need(hex64(expected))
        self._begin(channel, call, path)
        try:
            need(observe() == channel.pin)
            data = fetch(path)
            need(type(data) is bytes and 0 < len(data) <= (65536,256,512)[PATHS.index(path)])
            need(sha256(data).hexdigest() == expected and observe() == channel.pin)
            text = data.decode('utf-8', errors='strict')
            with self.db as db:
                db.execute('BEGIN IMMEDIATE')
                self._current(db, channel)
                need(db.execute('''UPDATE calls SET state='released',digest=?
                    WHERE event=? AND call=? AND path=? AND state='reading' ''',
                    (expected,channel.event,call,path)).rowcount == 1)
            return text
        except Exception as exc:
            with self.db as db:
                db.execute('''UPDATE events SET state='blocked' WHERE event=? AND stream=?
                    AND pin=? AND state='pending' ''', channel.binding())
            raise Denied('read withheld') from exc
