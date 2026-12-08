"""Adds the 'Rarity Rank' attribute to docs/n/*.json and trait odds + teaser ranks to docs/site.json."""
import json, glob
from collections import Counter
TYPES = ['Tier', 'Tag Generation', 'Tag Icon', 'Tag Condition', 'Background']
cnt = {t: Counter() for t in TYPES}
by_name = {}
files = sorted(glob.glob('docs/n/*.json'))
for f in files:
    m = json.load(open(f))
    a = m['attributes']
    if not any(x['trait_type'] == 'Rarity Rank' for x in a):
        a.append({'trait_type': 'Rarity Rank', 'value': m['x_bitbeanie']['rarity_rank'], 'display_type': 'number', 'max_value': 2010})
        json.dump(m, open(f, 'w'), ensure_ascii=False, separators=(',', ':'))
    for x in a:
        if x['trait_type'] in cnt: cnt[x['trait_type']][x['value']] += 1
    by_name[m['name']] = m['x_bitbeanie']['rarity_rank']
n = len(files)
site = json.load(open('docs/site.json'))
site['odds'] = {t: {k: round(100 * v / n, 2) for k, v in sorted(c.items(), key=lambda kv: kv[1])} for t, c in cnt.items()}
site['counts'] = {t: dict(c) for t, c in cnt.items()}
for t in site['teaser']:
    if t.get('name') in by_name: t['rank'] = by_name[t['name']]
json.dump(site, open('docs/site.json', 'w'), ensure_ascii=False, separators=(',', ':'))
print(n, {t: len(c) for t, c in cnt.items()}, [t.get('rank') for t in site['teaser']])
