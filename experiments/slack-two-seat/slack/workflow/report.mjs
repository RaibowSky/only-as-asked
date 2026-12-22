// Independent check of a model-written handoff. There is no expected answer.
// It verifies layout, coverage, status, order and copied figures, not prose quality.
const ticket=/\b[A-Z]-[0-9]{3}\b/g;
const numbers=s=>new Set(s.match(/[0-9]+/g)??[]);
export function writtenReport(rows,first,notice,report){
  const need=ok=>{if(!ok)throw Error('Slack handoff refused')};
  need(typeof report==='string'&&report.length>0&&report.length<2900&&
    !/[<>&\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/.test(report));
  const known=new Map(rows.map(r=>[r.id,r]));
  need((report.match(ticket)??[]).every(id=>known.has(id)));
  const items=report.split('\n\n'),lead=/^Start here: (.{10,220})$/u.exec(items.shift());
  need(lead&&items.pop()===notice&&items.length===known.size);
  let last=-1,urgent;
  for(const item of items){
    const m=/^\[(High|Medium|Low)\] ([A-Z]-[0-9]{3}) \((open|resolved)\)\n(.{10,280})\nNext: (.{10,240})$/u.exec(item);
    need(m);
    const [,priority,id,status,what]=m,row=known.get(id);
    // Deleting the row makes a repeated or missing ticket impossible.
    need(row&&known.delete(id)&&row.status===status&&(priority==='Low')===(status==='resolved'));
    const allowed=numbers(row.message);
    need([...numbers(what.replace(ticket,''))].every(n=>allowed.has(n)));
    const rank=2*Number(status!==first)+Number(priority!=='High');
    need(rank>=last);last=rank;
    if(priority==='High')urgent??=id;
  }
  need(!urgent||lead[1].includes(urgent));
}
// Independent check of a free answer about somebody's own tickets. Only their own ticket
// numbers and figures from their own material may appear. It does not judge the prose.
export function ownAnswer(rows,notice,question,body){
  const need=ok=>{if(!ok)throw Error('Slack answer refused')};
  need(typeof body==='string'&&body.length>=2&&body.length<=900&&body===body.trim()&&
    !/[<>&\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/.test(body));
  need((body.match(ticket)??[]).every(id=>rows.some(r=>r.id===id)));
  const known=numbers([notice,question,...rows.map(r=>r.message)].join(' '));
  // Small counts such as "2 open tickets" are the model's own arithmetic.
  need([...numbers(body.replace(ticket,''))].every(n=>Number(n)<=10||known.has(n)));
}
