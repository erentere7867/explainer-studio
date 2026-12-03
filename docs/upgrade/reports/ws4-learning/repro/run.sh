#!/bin/bash
# The WS4 browser check: a copy of the owner's lessons (read only), a seeded learner history, the hand-written review
# answers for the agent provider, and the app on port 8814 with no paid model (replay/agent, silent narration).
#   bash docs/upgrade/reports/ws4-learning/repro/run.sh      then: node docs/upgrade/reports/ws4-learning/repro/browser.mjs ipad 1180 820
set -e
W=$(cd "$(dirname "$0")/../../../../.." && pwd) S=${SOURCE:-/home/ubuntu/explainer-studio} D=/tmp/ws4-data A=/tmp/ws4-agent
kill $(ss -ltnp | grep ':8814 ' | grep -o 'pid=[0-9]*' | cut -d= -f2) 2>/dev/null || true; sleep 1
rm -rf $D $A; mkdir -p $D/jobs $D/lessons $A "$W/out"
for id in 376d4f8e9009 522e73dc24ef dc5cf9087b3f 36df9141724e; do
  cp -r $S/app-data/jobs/$id $D/jobs/; cp -r $S/app-data/lessons/job-$id* $D/lessons/
  for o in $S/out/job-$id*; do [ -e "$W/out/$(basename $o)" ] || cp -r "$o" "$W/out/"; done
done
cp "$(dirname "$0")"/agent/*.txt $A/
node "$(dirname "$0")/seed.mjs"
cd "$W"
PORT=8814 APP_DATA=$D APP_TUTOR=agent:$A APP_LLM=replay:/tmp/ws4-none APP_READ_LLM=replay:/tmp/ws4-none APP_BOARD_LLM=replay:/tmp/ws4-none \
  APP_TTS_MODEL=fake setsid node --env-file=.env app/server.mjs > /tmp/ws4-server.log 2>&1 &
for i in $(seq 1 40); do ss -ltn | grep -q ':8814 ' && break; sleep 0.25; done
echo "http://127.0.0.1:8814 (log: /tmp/ws4-server.log)"
