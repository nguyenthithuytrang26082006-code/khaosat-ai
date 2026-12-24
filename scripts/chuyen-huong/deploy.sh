#!/bin/sh
# Deploy ban CHUYEN HUONG len du an Pages cu "khaosat-ai" (khaosat-ai-490.pages.dev -> fptsurvey.pages.dev).
# Can dang nhap tai khoan Cloudflare CU (npx wrangler login). Chay:  sh scripts/chuyen-huong/deploy.sh
# Chep ra thu muc tam NGOAI repo roi moi deploy: chay ngay trong repo, wrangler tron ca wrangler.toml + .dev.vars
# o thu muc goc (CSDL, bien, khoa API cua du an fptsurvey) vao ban deploy.
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
W="$HERE/../../node_modules/.bin/wrangler"
D=$(mktemp -d)
cp -r "$HERE/wrangler.toml" "$HERE/dist" "$D/"
cd "$D"
"$W" pages deploy --branch main --commit-message "Chuyen huong sang fptsurvey.pages.dev"
rm -rf "$D"
