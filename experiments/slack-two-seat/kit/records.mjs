// What people allowed, what the notice says and what happened. Metadata only:
// the log never holds ticket text, reports or message text.
import {PEOPLE,person,manages} from '../slack/people.mjs';
import {check} from '../slack/receiver.mjs';
const ASK=10*60000,USE=10*60000,NO=60*60000;
export function records(db,first,clock=Date.now){
  db.exec('CREATE TABLE IF NOT EXISTS loans(id INTEGER PRIMARY KEY,borrower TEXT NOT NULL,owner TEXT NOT NULL,state TEXT NOT NULL,atMs INTEGER NOT NULL,job TEXT UNIQUE);'+
    'CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY,atMs INTEGER NOT NULL,actor TEXT,what TEXT NOT NULL,target TEXT);'+
    'CREATE TABLE IF NOT EXISTS notice(id INTEGER PRIMARY KEY CHECK(id=1),text TEXT NOT NULL);');
  db.prepare('INSERT INTO notice VALUES(1,?) ON CONFLICT(id) DO NOTHING').run(first);
  // A yes that was being used when the operator stopped is gone.
  db.exec("UPDATE loans SET state='DONE' WHERE state='USED'");
  const log=(actor,what,target=null)=>{db.prepare('INSERT INTO log(atMs,actor,what,target) VALUES(?,?,?,?)').run(clock(),actor,what,target)};
  const latest=(borrower,owner)=>db.prepare('SELECT * FROM loans WHERE borrower=? AND owner=? ORDER BY id DESC LIMIT 1').get(borrower,owner);
  const fresh=(row,state,ms)=>row?.state===state&&clock()-row.atMs<ms;
  const move=(row,state,job=null)=>check(db.prepare('UPDATE loans SET state=?,atMs=?,job=? WHERE id=? AND state=?').run(state,clock(),job,row.id,row.state).changes===1);
  const name=s=>s?person(s).name:'The operator';
  return Object.freeze({
    log,
    notice:()=>db.prepare('SELECT text FROM notice').get().text,
    post(text){check(typeof text==='string'&&text.startsWith('Company notice: '));db.prepare('UPDATE notice SET text=?').run(text)},
    // One question per pair. After a no, the owner is left alone for an hour.
    ask(borrower,owner){
      const row=latest(borrower,owner);
      if(fresh(row,'ASKED',ASK))return 'WAITING';
      if(fresh(row,'REFUSED',NO))return 'REFUSED';
      db.prepare("INSERT INTO loans(borrower,owner,state,atMs) VALUES(?,?,'ASKED',?)").run(borrower,owner,clock());
      log(borrower,'asked',owner);
      return 'NEW';
    },
    // Who is waiting for this owner, or holds an unused yes.
    waiting:(owner,held=false)=>PEOPLE.filter(p=>{
      const row=p.seat!==owner&&latest(p.seat,owner);
      return row&&(fresh(row,'ASKED',ASK)||held&&(fresh(row,'ALLOWED',USE)||row.state==='USED'));
    }).map(p=>p.seat),
    lent:borrower=>PEOPLE.filter(p=>p.seat!==borrower&&fresh(latest(borrower,p.seat),'ALLOWED',USE)).map(p=>p.seat),
    allow(owner,borrower){
      const row=latest(borrower,owner);
      if(!fresh(row,'ASKED',ASK))return false;
      move(row,'ALLOWED');log(owner,'allowed',borrower);return true;
    },
    refuse(owner,borrower){
      const row=latest(borrower,owner);
      if(!fresh(row,'ASKED',ASK)&&!fresh(row,'ALLOWED',USE)&&row?.state!=='USED')return false;
      move(row,'REFUSED');log(owner,'refused',borrower);return true;
    },
    spend(borrower,owner,job){
      const row=latest(borrower,owner);
      if(!fresh(row,'ALLOWED',USE))return false;
      move(row,'USED',job);return true;
    },
    spending:job=>db.prepare('SELECT state FROM loans WHERE job=?').get(job)?.state==='USED',
    finish(job){db.prepare("UPDATE loans SET state='DONE' WHERE job=? AND state='USED'").run(job)},
    dropLoans(seat){db.prepare("UPDATE loans SET state='VOID' WHERE (borrower=? OR owner=?) AND state IN ('ASKED','ALLOWED','USED')").run(seat,seat)},
    who(status){
      return PEOPLE.map(p=>{
        const row=status(p.seat),lent=PEOPLE.filter(o=>o.seat!==p.seat&&fresh(latest(p.seat,o.seat),'ALLOWED',USE));
        return p.name+(p.role==='manager'?' (manager)':'')+(!row?': no Slack account yet':row.enabled?'':': suspended')+
          '\nOwn tickets: read. Company notice: '+(manages(p.seat)?'read and change.':'read.')+
          (lent.length?'\nOne look, lent by: '+lent.map(o=>o.name).join(', ')+'.':'');
      }).join('\n\n')+'\n\nNobody can open another desk without a yes from its owner.';
    },
    today(){
      const start=new Date(clock());start.setHours(0,0,0,0);
      const rows=db.prepare('SELECT * FROM log WHERE atMs>=? ORDER BY id DESC LIMIT 20').all(start.getTime()).reverse();
      const say={report:()=>'got their handoff',ask:()=>'asked about their own tickets','peek-denied':t=>'tried to open '+t+"'s tickets: blocked",'peek-allowed':t=>'opened '+t+"'s tickets once, with permission",
        'notice-denied':()=>'tried to change the notice: blocked','notice-allowed':()=>'changed the notice',asked:t=>'asked '+t+' for one look',
        allowed:t=>'said yes to '+t,refused:t=>'said no to '+t,suspend:t=>'suspended '+t,restore:t=>'restored '+t,stopped:()=>'had a job stopped, nothing sent'};
      if(!rows.length)return 'Nothing happened today.';
      return rows.map(r=>new Date(r.atMs).toTimeString().slice(0,5)+'  '+name(r.actor)+' '+
        (say[r.what]?.(r.target&&name(r.target))??'tried a manager command: refused')).join('\n');
    }
  });
}
