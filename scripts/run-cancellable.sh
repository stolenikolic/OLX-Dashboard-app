#!/usr/bin/env bash
# Cancel workflow signal stigne do ovog shela. npm ga ne proslijedi node-u,
# pa job inače traje do kraja. Monitor mode drži djecu u sopstvenoj grupi,
# a trap tu grupu ugasi.
set -m
"$@" &
pid=$!

cleanup() {
  echo "Cancel workflow — gasim procesnu grupu ${pid}."
  kill -TERM -"${pid}" 2>/dev/null || kill -TERM "${pid}" 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10 11 12; do
    if ! kill -0 -"${pid}" 2>/dev/null; then
      wait "${pid}" 2>/dev/null || true
      exit 130
    fi
    sleep 1
  done
  kill -KILL -"${pid}" 2>/dev/null || kill -KILL "${pid}" 2>/dev/null || true
  wait "${pid}" 2>/dev/null || true
  exit 130
}

trap cleanup TERM INT
wait "${pid}"
status=$?
trap - TERM INT
exit "${status}"
