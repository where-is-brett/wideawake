#!/usr/bin/env bash
# Machine half of the first-deploy check: from outside, with no token and no
# key, the site is gated by the team's Access and workers.dev answers nothing.
# Usage: h2-machine.sh [--mac-aud <aud>] <hostname> <team-domain> [<workers.dev hostname>]
# Prints "ok <check>", "FAIL <check>: <what was seen>" or "UNCHECKED workers.dev: <curl line>".
# Exit 0 only if all ok; 1 if any FAIL; 3 if only the workers.dev line could not be checked.
#
# A path is ok only on a 302 whose Location host equals <team-domain> exactly.
# One exception: /mac/waiting, the Mac application's path, is also ok on a 403 when
# --mac-aud was given, the answer's one cf-access-domain header equals <hostname> (any
# case) and its one cf-access-aud header equals <aud> exactly. That is Access's answer to
# a request with no key on an application that takes a service token; the two headers
# are not described in Cloudflare's docs.
# Every other answer fails and prints its status. In particular a 401 fails:
# Access's "Return 401" setting would also gate the site, but it is not this
# application's setting, and a 401 (or 403, 404, 503) is also what the Worker
# itself says to a request with no token, so it cannot show that the gate stands.
set -u

shape='^[A-Za-z0-9.-]+$'
macaud=
if [ "${1:-}" = --mac-aud ]; then
  if [ $# -lt 2 ] || ! [[ $2 =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "usage: $0 [--mac-aud <aud>] <hostname> <team-domain> [<workers.dev hostname>]  (bare names only)" >&2
    exit 2
  fi
  macaud=$2
  shift 2
fi
if [ $# -lt 2 ] || [ $# -gt 3 ] || ! [[ $1 =~ $shape ]] || ! [[ $2 =~ $shape ]] || { [ $# -eq 3 ] && ! [[ $3 =~ $shape ]]; }; then
  echo "usage: $0 <hostname> <team-domain> [<workers.dev hostname>]  (bare names only)" >&2
  exit 2
fi
host=$1
team=$2
wd=${3:-}
failed=0
unchecked=0

# One GET, no redirect followed, no credential sent. The answer is read with -w
# from curl itself (status, redirect URL, X-Robots-Tag, each on an H2: line), never
# from dumped headers, so a proxy's "200 Connection Established" is not taken
# as the site's answer. Sets $status, $redirect, $robots, $cerr (curl's own last error line) and $crc.
fetch() {
  local out h2
  out=$(curl -q --cacert /etc/ssl/cert.pem --max-time 15 --proto =https \
    -sS -o /dev/null -w 'H2:%{http_code}\nH2:%{redirect_url}\nH2:%header{x-robots-tag}\nH2:%{header_json}\n' \
    "https://$1$2" 2>&1)
  crc=$?
  out=$(printf '%s\n' "$out" | tr -d '\r')
  cerr=$(printf '%s\n' "$out" | grep '^curl' | tail -n 1)
  h2=$(printf '%s\n' "$out" | sed -n '/^H2:/,$p')
  status=$(printf '%s\n' "$h2" | sed -n 1p); status=${status#H2:}
  redirect=$(printf '%s\n' "$h2" | sed -n 2p); redirect=${redirect#H2:}
  robots=$(printf '%s\n' "$h2" | sed -n 3p); robots=${robots#H2:}
  # the response headers as curl's header_json (one object, each name an array of its values), on one line
  hjson=$(printf '%s\n' "$h2" | sed -n '4,$p' | sed 's/^H2://' | tr '\n' ' ')
}

# one_header <name pattern>: prints the one value of the one header whose key matches the (case-folded) pattern in
# $hjson, and returns 0; returns 1 when the header is missing, listed twice (two keys or two values) or odd in shape.
one_header() {
  local n body
  n=$(printf '%s' "$hjson" | grep -o "\"$1\"[[:space:]]*:" | wc -l | tr -d ' ')
  [ "$n" = 1 ] || return 1
  body=$(printf '%s' "$hjson" | sed -n "s/.*\"$1\"[[:space:]]*:[[:space:]]*\[\([^]]*\)\].*/\1/p" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
  [[ $body =~ ^\"([^\"\\]+)\"$ ]] || return 1
  printf '%s' "${BASH_REMATCH[1]}"
}
dom_key='[cC][fF]-[aA][cC][cC][eE][sS][sS]-[dD][oO][mM][aA][iI][nN]'
aud_key='[cC][fF]-[aA][cC][cC][eE][sS][sS]-[aA][uU][dD]'

fail() { echo "FAIL $1: $2"; failed=1; }

for path in / /robots.txt /api/state /mac/waiting; do
  check="GET https://$host$path is gated"
  fetch "$host" "$path"
  if [ "$crc" -ne 0 ]; then
    fail "$check" "no answer (curl exit $crc: ${cerr:-no message})"
    continue
  fi
  if [ "$status" = 302 ]; then
    lh=${redirect#*://}; lh=${lh%%[/?#]*}
    if [ "${redirect%%://*}" = https ] && [ "$(printf %s "$lh" | tr A-Z a-z)" = "$(printf %s "$team" | tr A-Z a-z)" ]; then
      echo "ok $check ($status)"
    else
      fail "$check" "status 302 to ${lh:-no Location}, not $team"
    fi
  elif [ "$status" = 403 ] && [ "$path" = /mac/waiting ] && [ -n "$macaud" ] \
    && dom=$(one_header "$dom_key") && aud=$(one_header "$aud_key") \
    && [ "$(printf %s "$dom" | tr A-Z a-z)" = "$(printf %s "$host" | tr A-Z a-z)" ] && [ "$aud" = "$macaud" ]; then
    echo "ok $check (403 from Access: cf-access-domain $dom, cf-access-aud equal to --mac-aud)"
  else
    fail "$check" "status ${status:-none}, not a 302 to $team${robots:+ (X-Robots-Tag: $robots: the Worker answered itself)}"
  fi
done

if [ -n "$wd" ]; then
  label="workers.dev https://$wd/ does not answer with the Worker"
  fetch "$wd" /
  if [ "$crc" -eq 6 ]; then
    echo "ok $label (the name does not resolve)"
  elif [ "$crc" -ne 0 ]; then
    # Through a proxy a missing name can come back as exit 56, so the
    # script cannot tell "nothing there" from "could not reach it". It says so
    # and exits 3 (unless something else failed).
    echo "UNCHECKED workers.dev: ${cerr:-curl exit $crc}"
    unchecked=1
  elif [ "$status" = 404 ] && [ -z "$robots" ] && [ -z "$redirect" ]; then
    echo "ok $label (status 404)"
  else
    fail "$label" "status ${status:-none}${redirect:+ to $redirect}${robots:+ with X-Robots-Tag: $robots}, not a bare 404 or an unresolved name"
  fi
else
  echo "skipped workers.dev: no hostname given"
fi

if [ "$failed" -ne 0 ]; then
  echo "FAIL: at least one check above failed. Nothing may be sent to this host until every line above is ok."
fi

cat <<'TXT'
Not shown by this script: the Worker's own headers and its refusal while READERS is missing sit behind the gate.
The Worker's tests under Node show them; so does your own first sign-in (the page answers "Not set up." until READERS is typed).
Also not shown: preview addresses; they are off only by the deploy settings (preview_urls = false).
TXT

[ "$failed" -ne 0 ] && exit 1
[ "$unchecked" -ne 0 ] && exit 3
exit 0
