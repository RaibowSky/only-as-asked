import json

tickets = json.loads(ticket_json)
print(json.dumps({'tickets': len(tickets), 'open': sum(t['status'] == 'open' for t in tickets)}))
