# Схема для звірки: рядок у рядок, крім трьох місць, які різняться й у здорових баз.
import re,sys
rows=sys.stdin.read().split('\n'); out=[]; acl=[]
for l in rows:
    if re.match(r'(GRANT|REVOKE) ',l): acl.append(l); continue                        # порядок прав залежить від порядку видачі
    l=re.sub(r"^(\s*AS \$\$select ')[^']+('::timestamptz\$\$;)$",r'\1ЧАС\2',l)        # час накату, вписаний у функцію
    if 'team_launch_buyers_value_check' in l:                                          # відкат ставить його NOT VALID: кириличні імена вже можуть бути
        acl.append('CHECK '+re.sub(r'^.*?CHECK |( NOT VALID)?[;,]?$','',l)); continue
    if l=='ALTER TABLE public.team_launch_buyers': continue
    out.append(l.rstrip(','))
print('\n'.join(out+sorted(acl)))
