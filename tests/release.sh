#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(dsh --version) == '0.3.0-rc.2' ]] || { echo '需要 dsh 0.3.0-rc.2' >&2; exit 1; }
# dsh mounts an empty /tmp inside bwrap, even if a Python environment lives there.
work=$(mktemp -d "$HOME/.kd1-release.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
pnpm pack --pack-destination "$work"
tar -tzf "$work"/*.tgz > "$work/contents"
skill=skills/dsh-kd1-anime
guides=("$skill"/references/{authoring,design,review,troubleshooting}.md "$skill"/scenes/index.md
        "$skill"/references/manimgx/{index,layout,math,motion,plots,rendering}.md)
# Check source presence independently of the tarball: a packaging bug must not
# silently turn a full candidate into a successful code-only run.
export KD1_FULL_PACKAGE=0
for guide in "${guides[@]}"; do
  if [[ -e "$guide" ]]; then KD1_FULL_PACKAGE=1; break; fi
done
if [[ $KD1_FULL_PACKAGE == 0 ]]; then
  if [[ ${KD1_REQUIRE_GUIDES:-0} == 1 ]] || grep -q 'kd1_scene' "$skill/SKILL.md"; then
    echo '发布候选包缺少完整的教学指南。' >&2
    exit 1
  fi
  echo '仅验证代码包：缺少可选教学指南，不生成发布候选产物。'
  guides=()
fi
for asset in protocol/v2/{request,response}.json protocol/scenes/v1.json \
  python/src/dsh_kd1_anime/{native,diagnostics,isolation}.py \
  "$skill"/{SKILL,references/scene}.md "${guides[@]}" \
  "$skill"/scenes/{complete_square,secant_limit,pendulum_compare,linear_map,section_3d}.py; do
  grep -Fxq "package/$asset" "$work/contents" || { echo "缺少插件资源 $asset" >&2; exit 1; }
done
if grep -Eq '^package/(protocol/v1/|python/src/dsh_kd1_anime/models/)|/(\.venv|kd1-lessons|kd1-experiments|\.env|\.git|__pycache__|node_modules)(/|$)|\.(mp4|whl|pem|key)$' "$work/contents"; then
  echo '发布包包含旧协议、专题适配或虚拟环境。' >&2
  exit 1
fi
cp tests/profile-driver.mjs "$work/"
export UV_CACHE_DIR="$(uv cache dir)"
export HOME="$work/home" DSH_HOME="$work/dsh"
mkdir -p "$HOME" "$work/lesson"
cd "$work/lesson"
profile="$DSH_HOME/profiles/kd1-smoke"
dsh --profile kd1-smoke --from-default-profile web --dump-config > "$work/before"
dsh plugin --profile kd1-smoke add "$work"/*.tgz
bundle="$profile/node_modules/dsh-kd1-anime"
[[ ! -e "$bundle/python/.venv" && ! -e "$bundle/python/tests" && ! -e "$bundle/src" ]]
version=$(node -p "require('$bundle/package.json').version")
managed="$HOME/.local/share/dsh-kd1-anime"
marker="$managed/$version/.kd1-ready"
[[ ! -e "$managed" ]]
# On slow runners reuse only downloaded wheels. The plugin must verify the digest,
# fetch its own interpreter, and build a fresh worker without calling setup.
if [[ -n ${KD1_BOOTSTRAP_CACHE:-} ]]; then
  mkdir -p "$managed/bootstrap"
  cp "$KD1_BOOTSTRAP_CACHE"/uv-*.whl "$managed/bootstrap/"
fi
printf '%s\n' '- insert:' '    - id: kd1-smoke-driver' '      name: ./profile-driver.mjs' > "$work/check.yml"
run() {
  timeout 690s dsh --profile kd1-smoke --patch "$work/check.yml" --no-open --port 0 2>&1 | sed -E 's/\?token=[^ ]+/?token=REDACTED/g' | tee "$work/run.log"
  grep -q KD1_PROFILE_OK "$work/run.log"
}
run
[[ $(cat "$marker") == "$version" ]]
node "$bundle/dist/env.js" doctor
# A healthy restart must work even when the installer cache and network are unavailable.
rm -rf -- "$managed/bootstrap"
stamp=$(stat -c '%i:%y' "$marker")
printf '%s\n' '- id: dsh-kd1-anime' '  config:' '    pythonScenes: true' >> "$work/check.yml"
KD1_RESTART=1 HTTPS_PROXY=http://127.0.0.1:1 run
[[ $(stat -c '%i:%y' "$marker") == "$stamp" && ! -d "$managed/bootstrap" ]]
node "$bundle/dist/env.js" clear-cache "$PWD"
test -z "$(find kd1-experiments/artifacts -name '*.json' -print -quit)"
test -n "$(find kd1-experiments -name revision.json -print -quit)"
find kd1-lessons kd1-experiments -type f -exec sha256sum {} + > "$work/files"
grep -q '/scene.py$' "$work/files"
grep -q '\.mp4$' "$work/files"
grep -q '\.png$' "$work/files"
dsh plugin --profile kd1-smoke remove dsh-kd1-anime
dsh --profile kd1-smoke --dump-config > "$work/after"
cmp "$work/before" "$work/after"
sha256sum --check --quiet "$work/files"
if [[ -n ${GITHUB_OUTPUT:-} ]]; then
  echo "full_package=$KD1_FULL_PACKAGE" >> "$GITHUB_OUTPUT"
  if [[ $KD1_FULL_PACKAGE == 1 ]]; then
    mkdir -p "$RUNNER_TEMP/kd1-candidate"
    cp "$work"/*.tgz "$RUNNER_TEMP/kd1-candidate/"
  fi
fi
