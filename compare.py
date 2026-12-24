"""compare.py out <removed n>... [race]: what left, changed and came between two dumps of the whole database."""
import json, sys, collections, re
out = sys.argv[1]; race = 'race' in sys.argv; gone_n = {a for a in sys.argv[2:] if a.isdigit()}
keys = dict(l.rstrip('\n').split('|') for l in open(f'{out}/keys.txt'))
spaces = dict(l.rstrip('\n').split('|') for l in open(f'{out}/spaces.txt'))
uuid = re.compile(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}')

def load(which):
    tables, name = {}, None
    for line in open(f'{out}/{which}/all.txt'):
        line = line.rstrip('\n')
        if line.startswith('==='):
            name = line[3:]; tables[name] = {}; n = 0; continue
        # COPY text: the backslash is doubled.
        row = json.loads(line.replace('\\\\', '\\')); pk = keys.get(name)
        k = tuple(json.dumps(row[c]) for c in pk.split(',')) if pk else line
        tables[name][k] = row
    return tables

was, now = load('was'), load('is')
removed = {i for n, i in spaces.items() if n in gone_n}
alive = {i for n, i in spaces.items() if n not in gone_n and (not race or int(n) <= 100)}
text = lambda r: json.dumps(r)
left = [(t, k, r) for t in was for k, r in was[t].items() if k not in now.get(t, {})]
# What the space owned is what names it, or names something it owned.
known, reach, rest = set(removed), [], left
if race: known |= {i for n, i in spaces.items() if int(n) > 100}
while True:
    more, still = [], []
    for item in rest:
        (more if known & set(uuid.findall(text(item[2]))) else still).append(item)
    if not more: break
    for t, k, r in more:
        for c in ('id', *(keys.get(t, '').split(','))):
            v = r.get(c)
            if isinstance(v, str) and uuid.fullmatch(v) and c != 'user_id' and c != 'team_id': known.add(v)
        # A key in the vault is named by the row, not the other way round.
        for c, v in r.items():
            if c.endswith('secret_id') and v: known.add(v)
    reach += more; rest = still
count = lambda items: ', '.join(f'{t} {n}' for t, n in sorted(collections.Counter(t for t, *_ in items).items()))
bad = 0
print('rows that left:', len(left), '; of the erased spaces:', len(reach)); print('  ', count(reach)[:3000])
if rest: print('LEFT AND NOT TRACED TO THEM:', count(rest)); bad += not race
# In the race the minute's sweep works beside the erasing: it takes the neighbours' confirmed receipts
# over an hour old with their keys, and a computer that rotates replaces its key. Each such row must
# show it; one that does not is a loss.
if race and rest:
    import datetime
    perms = {r['id']: r for r in was['private.team_recovery_delegations'].values()}
    after = {r['id']: r for r in now['private.team_recovery_delegations'].values()}
    aged = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(hours=1)
    swept = [r for t, k, r in rest if t == 'private.team_recovery_claim_receipts' and r['delegation_id'] in after and r['state'] == 'confirmed'
             and r['operation_id'] is None and datetime.datetime.fromisoformat(r['created_at']) < aged]
    own = {r['response_secret_id'] for r in swept}
    replaced = {r['rotation_secret_id'] for i, r in perms.items() if i in after and after[i]['rotation_secret_id'] != r['rotation_secret_id']}
    odd = [(t, k, r) for t, k, r in rest if not (t == 'private.team_recovery_claim_receipts' and r in swept)
           and not (t == 'vault.secrets' and r['id'] in own | replaced)]
    print('  of them the sweep of living computers:', len(swept), 'receipts; keys of those', len([1 for t, k, r in rest if t == 'vault.secrets' and r['id'] in own]),
          '; keys replaced by a rotation', len([1 for t, k, r in rest if t == 'vault.secrets' and r['id'] in replaced]), '; UNEXPLAINED', len(odd), count(odd))
    bad += bool(odd)
foreign = [(t, k, r) for t, k, r in left if alive & set(uuid.findall(text(r)))]
print('rows that left and name a living space:', len(foreign), count(foreign)); bad += bool(foreign) and not race
changed = collections.defaultdict(collections.Counter)
for t in was:
    for k, r in was[t].items():
        n = now.get(t, {}).get(k)
        if n is not None and n != r:
            cols = ','.join(sorted(c for c in r if r[c] != n.get(c)))
            who = 'erased' if removed & set(uuid.findall(text(r))) else 'others'
            changed[t][(cols, who)] += 1
print('rows that changed:')
for t, c in sorted(changed.items()): print('  ', t, '; '.join(f'{cols} ({who}) x{n}' for (cols, who), n in c.items())[:500])
came = [(t, k, r) for t in now for k, r in now[t].items() if k not in was.get(t, {})]
print('rows that came:', count(came)[:2500])
still = collections.Counter(t for t in now for r in now[t].values() if removed & set(uuid.findall(text(r))))
print('rows that still name an erased space:', dict(still))
print('== money and the shared pool')
for t in sorted(was):
    if re.search(r'tariff|referral|promo|ai_credit|guest_spaces|catalog_global_(images|aliases)|google_drive_credentials', t) and was[t]:
        a, b = was[t], now.get(t, {}); same = sum(1 for k in a if b.get(k) == a[k])
        amounts = lambda d: round(sum(float(v) for r in d.values() for c, v in r.items() if re.search('amount|usd', c) and isinstance(v, (int, float))), 2)
        print(f'  {t}: was {len(a)}, is {len(b)}, untouched {same}, sum {amounts(a)} -> {amounts(b)}')
        lost = len([k for k in a if k not in b])
        if lost and not race: print('   LOST', lost); bad += 1
quiet = [n for n in spaces if n not in gone_n and int(n) <= 100]
for n in quiet:
    i = spaces[n]
    own = [(t, k) for t in was for k, r in was[t].items() if r.get('team_id') == i or r.get('id') == i or r.get('team_ref') == i]
    lost = [t for t, k in own if k not in now.get(t, {})]; diff = [t for t, k in own if k in now.get(t, {}) and now[t][k] != was[t][k]]
    print(f'space {n}: {len(own)} rows, lost {len(lost)} {dict(collections.Counter(lost))}, changed {len(diff)} {dict(collections.Counter(diff))}')
    if not race: bad += bool(lost or diff)
print('RESULT', 'race: read above' if race else ('OK' if not bad else f'BAD {bad}'))
sys.exit(1 if bad else 0)
