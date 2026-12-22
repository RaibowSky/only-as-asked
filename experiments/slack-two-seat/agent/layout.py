import json
def present(values):
    rows=json.loads(values[0]);assert len(rows)==4 and all(set(r)=={'id','status','message'} for r in rows)
    return json.dumps(dict(preference=values[1],notice=values[2],tickets=rows),ensure_ascii=False)

def submitted(values,arg):
    if set(arg)!={'tickets'} or type(arg['tickets']) is not list or len(arg['tickets'])!=4:raise ValueError('invalid count')
    codes={}
    for x in arg['tickets']:
        if set(x)!={'id','label'} or x['id'] in codes or x['label'] not in ('LOGIN','CHECKOUT','FIXED','OTHER'):raise ValueError('invalid entry')
        codes[x['id']]=x['label']
    if set(codes)!={r['id'] for r in json.loads(values[0])}:raise ValueError('wrong ticket set')
    return codes