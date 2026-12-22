// These policy fixtures have ASCII keys and values and small integer fields.
export function canonicalPolicy(policy){
  const s=JSON.stringify(policy,(_,v)=>v && typeof v==='object' && !Array.isArray(v)?
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  if(!/^[\x20-\x7e]+$/.test(s))throw Error('Unsupported policy');
  return s;
}
