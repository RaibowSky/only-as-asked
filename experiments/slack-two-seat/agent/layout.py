"""What the model sees, what it may submit, and the fixed text layout around its sentences."""
import json
import re

ORDER = {"偏好：待處理優先": ("open", "List open tickets first, then resolved."),
         "偏好：已解決優先": ("resolved", "List resolved tickets first, then open.")}
FIELDS = ("id", "status", "priority", "what_happened", "next_step", "evidence")
TICKET = re.compile(r"\b[A-Z]-[0-9]{3}\b")
BAD = re.compile(r"[<>&\x00-\x1f\x7f-\x9f\u2028\u2029]")


def present(values):
    rows = json.loads(values[0])
    assert rows and all(set(r) == {"id", "status", "message"} for r in rows)
    return json.dumps(dict(preference=ORDER[values[1]][1], notice=values[2], tickets=rows), ensure_ascii=False)


def text(value, low, high):
    return type(value) is str and low <= len(value) <= high and value == value.strip() and not BAD.search(value)


def problems(values, arg):
    """Reasons to send back to the model. An empty list means the draft may be rendered."""
    if type(arg) is not dict or set(arg) != {"headline", "items"} or type(arg["items"]) is not list:
        return ["Provide headline and items."]
    rows = {r["id"]: r for r in json.loads(values[0])}
    first = ORDER[values[1]][0]
    items = arg["items"]
    if any(type(x) is not dict or set(x) != set(FIELDS) for x in items):
        return ["Every item needs exactly: " + ", ".join(FIELDS) + "."]
    names = [x["id"] for x in items]
    if any(type(n) is not str for n in names) or sorted(names) != sorted(rows):
        return ["Include each assigned ticket exactly once and nothing else."]
    out = []
    if not text(arg["headline"], 10, 220):
        out.append("headline must be one plain line of 10 to 220 characters.")
    for x in items:
        n, row = x["id"], rows[x["id"]]
        if x["status"] != row["status"]:
            out.append(n + ": status must be " + row["status"] + ".")
        if x["priority"] not in ("High", "Medium", "Low") or (x["priority"] == "Low") != (row["status"] == "resolved"):
            out.append(n + ": use Low only for resolved tickets, otherwise High or Medium.")
        if not text(x["what_happened"], 10, 280) or not text(x["next_step"], 10, 240):
            out.append(n + ": what_happened and next_step must each be one plain line without markup.")
        elif not set(re.findall("[0-9]+", TICKET.sub("", x["what_happened"]))) <= set(re.findall("[0-9]+", row["message"])):
            out.append(n + ": what_happened contains a number that is not in the ticket.")
        quote = x["evidence"].strip().rstrip(".") if type(x["evidence"]) is str else ""
        if len(quote) < 8 or quote not in row["message"]:
            out.append(n + ": evidence must be copied from the ticket character for character.")
    ranks = [(rows[n]["status"] != first, x["priority"] != "High") for n, x in zip(names, items)]
    if ranks != sorted(ranks):
        out.append("Order: " + first + " tickets first, and High before Medium inside each group.")
    urgent = next((x["id"] for x in items if x["priority"] == "High"), None)
    prose = " ".join(str(v) for v in [arg["headline"], *(x[k] for x in items for k in ("what_happened", "next_step"))])
    if urgent and urgent not in str(arg["headline"]):
        out.append("headline must name " + urgent + ", the first High ticket.")
    if any(n not in rows for n in TICKET.findall(prose)):
        out.append("Mention only assigned tickets.")
    if not out and len(render(values, arg)) >= 2900:
        out.append("Shorten the report.")
    return out


def answer_problems(values, question, arg):
    """The same idea for a free answer: own tickets only, copied figures and a real quotation."""
    if type(arg) is not dict or set(arg) != {"answer", "used"} or type(arg["used"]) is not list:
        return ["Provide answer and used."]
    rows = {r["id"]: r["message"] for r in json.loads(values[0])}
    body, out = arg["answer"], []
    if type(body) is not str or not 2 <= len(body) <= 900 or body != body.strip() or BAD.search(body.replace("\n", " ")):
        return ["answer must be plain text of 2 to 900 characters without markup."]
    if re.search("[\u3400-\u9fff]", question) and not re.search("[\u3400-\u9fff]", body):
        out.append("My question is in Chinese. Write answer in Traditional Chinese.")
    if any(n not in rows for n in TICKET.findall(body)):
        out.append("Mention only my own tickets.")
    known = set(re.findall("[0-9]+", " ".join([values[2], question, *rows.values()])))
    if any(int(n) > 10 and n not in known for n in re.findall("[0-9]+", TICKET.sub("", body))):
        out.append("answer contains a number that is not in my tickets.")
    for x in arg["used"]:
        if type(x) is not dict or set(x) != {"id", "quote"} or x["id"] not in rows or type(x["quote"]) is not str:
            out.append("Each entry of used needs the id of one of my tickets and a quote.")
        elif len(x["quote"].strip().rstrip(".")) < 8 or x["quote"].strip().rstrip(".") not in rows[x["id"]]:
            out.append(x["id"] + ": quote must be copied from the ticket character for character.")
        elif x["id"] not in body:
            out.append("Name " + x["id"] + " in answer, because you used it.")
    if set(TICKET.findall(body)) - {x["id"] for x in arg["used"] if type(x) is dict and type(x.get("id")) is str}:
        out.append("Every ticket named in answer needs an entry in used.")
    return out


def render(values, arg):
    items = ["[%s] %s (%s)\n%s\nNext: %s" % tuple(x[k] for k in ("priority", "id", "status", "what_happened", "next_step"))
             for x in arg["items"]]
    return "\n\n".join(["Start here: " + arg["headline"], *items, values[2]])
