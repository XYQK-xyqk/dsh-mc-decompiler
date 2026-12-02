set +e
node -e "const p=require('./package.json');const set=new Set();for(const m of p.scripts.test.matchAll(/node (test\/[\w.-]+)/g))set.add(m[1]);console.log([...set].sort().join('\n'))" > docs/evidence/p250/suites.txt
: > docs/evidence/p250/red.txt
while read -r suite; do
  out=$(node "$suite" 2>&1)
  rc=$?
  line=$(printf '%s\n' "$out" | grep -E "passed, [0-9]+ failed" | tail -1)
  if [ $rc -ne 0 ] || printf '%s' "$line" | grep -qE "[1-9][0-9]* failed"; then
    printf '%s :: rc=%s :: %s\n' "$suite" "$rc" "$line" >> docs/evidence/p250/red.txt
    printf '%s\n' "$out" | grep "FAIL" >> docs/evidence/p250/red.txt
  fi
  printf '%s %s\n' "$suite" "$line"
done < docs/evidence/p250/suites.txt
