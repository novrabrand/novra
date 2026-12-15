#!/bin/bash
# usage: ./bump.sh b149   -> sets ver.json b and every const BUILD= to the same value
set -e
NEW="$1"; [ -z "$NEW" ] && { echo "need build id"; exit 1; }
cd "$(dirname "$0")"
python3 - "$NEW" <<'PY'
import re,sys,json
new=sys.argv[1]
for f in ['index.html','receipt.html','rail.html']:
    t=open(f,encoding='utf-8').read()
    t2,n=re.subn(r"const BUILD='b\d+';", "const BUILD='%s';"%new, t)
    if n==0: raise SystemExit('no BUILD in '+f)
    open(f,'w',encoding='utf-8').write(t2)
    print(f,new,n)
json.dump({"b":new},open('ver.json','w'))
print('ver.json',new)
PY
