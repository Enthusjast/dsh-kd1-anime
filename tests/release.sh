#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $(dsh --version) == '0.3.0-rc.2' ]] || { echo '需要 dsh 0.3.0-rc.2' >&2; exit 1; }
work=$(mktemp -d "$HOME/.kd1-release.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
pnpm pack --pack-destination "$work"
tar -tzf "$work"/*.tgz > "$work/contents"
skill=skills/dsh-kd1-anime
guides=("$skill"/references/{authoring,design,review,troubleshooting,roles,team,pedagogy}.md "$skill"/scenes/index.md
        "$skill"/references/manimgx/{index,layout,math,motion,plots,rendering}.md)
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
for asset in protocol/scenes/v1.json python/src/dsh_kd1_anime/{native,diagnostics,isolation,windows,doctor,temporal,narration,teaching/__init__,teaching/layout}.py \
  dist/{index,client,media/routes,tools/scene,runtime/identity}.js "dist/$skill/SKILL.md" "${guides[@]/#/dist/}" \
  "dist/$skill"/scenes/{complete_square,secant_limit,pendulum_compare,linear_map,section_3d,delay,measurement,velocity_components,flatten,projection,pointwise_sum,projection_inner_product,partial_sum_error}.py; do
  grep -Fxq "package/$asset" "$work/contents" || { echo "缺少插件资源 $asset" >&2; exit 1; }
done
if grep -Eq '^package/(protocol/(v[0-9]|examples)|dist/(experiments/|protocol.js|tools/(index|schema).js)|python/src/dsh_kd1_anime/(models/|views/|(__main__|export|lesson|expressions).py))|/references/scene.md$|/(\.venv|kd1-lessons|kd1-experiments|\.env|\.git|__pycache__|node_modules)(/|$)|\.(mp4|whl|pem|key)$' "$work/contents"; then
  echo '发布包包含退役模块或工作区文件。' >&2
  exit 1
fi
uv build --wheel --out-dir "$work" python
python/.venv/bin/python -I - "$work"/*.whl <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as wheel:
    modules = {name for name in wheel.namelist() if name.startswith('dsh_kd1_anime/')}
    assert modules == {f'dsh_kd1_anime/{n}.py' for n in ('__init__', 'native', 'diagnostics', 'doctor', 'isolation', 'windows', 'temporal', 'narration', 'teaching/__init__', 'teaching/layout')}, modules
    metadata = next(name for name in wheel.namelist() if name.endswith('.dist-info/METADATA'))
    assert b'fastjsonschema' not in wheel.read(metadata)
PY
uv venv --python 3.13 "$work/wheel-env"
uv pip install --python "$work/wheel-env/bin/python" "$work"/*.whl
capable=$(node --input-type=module -e "import {isolationAvailable} from './dist/runtime/capability.js'; console.log(Number(await isolationAvailable(process.argv[1])))" "$work/wheel-env/bin/python")
if [[ $capable == 0 && ${KD1_REQUIRE_ISOLATION:-0} == 1 ]]; then echo '未通过严格 Linux 隔离检查' >&2; exit 1; fi
if [[ $capable == 1 ]]; then
  node dist/env.js doctor "$work/wheel-env/bin/python"
else
  echo '仅校验随包自检场景；此环境不可作为原生场景发布证据。'
  (cd "$work"; for action in install png mp4; do wheel-env/bin/python -I -m dsh_kd1_anime.doctor "$action"; done)
fi
cp tests/profile-driver.mjs "$work/"
export UV_CACHE_DIR="$(uv cache dir)"
export HOME="$work/home" DSH_HOME="$work/dsh"
mkdir -p "$HOME" "$work/lesson"
cd "$work/lesson"
if [[ -n ${KD1_MIGRATION_SAMPLE:-} ]]; then
  cp -r "$KD1_MIGRATION_SAMPLE/." .
else
  legacy=exp_7bd032e9-9ecc-4e24-854a-3a13aa94f7fc
  mkdir -p "kd1-experiments/$legacy/1" kd1-experiments/artifacts
  printf '{"legacyId":"%s"}' "$legacy" > legacy.json
  echo 'opaque legacy record' > "kd1-experiments/$legacy/1/revision.json"
  printf 'preserve' > kd1-experiments/artifacts/legacy-index.json
fi
find . -type f -exec sha256sum {} + > "$work/before-files"
profile="$DSH_HOME/profiles/kd1-smoke"
dsh --profile kd1-smoke --from-default-profile web --dump-config > "$work/before"
dsh plugin --profile kd1-smoke add "$work"/*.tgz
bundle="$profile/node_modules/dsh-kd1-anime"
version=$(node -p "require('$bundle/package.json').version")
managed="$HOME/.local/share/dsh-kd1-anime"
marker="$managed/$version-flow/.kd1-ready"
printf '%s\n' '- insert:' '    - id: kd1-smoke-driver' '      name: ./profile-driver.mjs' > "$work/check.yml"
run() {
  KD1_STAGE=$1 timeout 870s dsh --profile kd1-smoke --patch "$work/check.yml" --no-open --port 0 2>&1 | sed -E 's/\?token=[^ ]+/?token=REDACTED/g' | tee "$work/run.log"
  grep -q "KD1_PROFILE_OK $1" "$work/run.log"
}
run disabled
[[ ! -e "$managed" ]]
if [[ $capable == 1 ]]; then
  printf '%s\n' '- id: dsh-kd1-anime' '  config:' '    pythonScenes: true' >> "$work/check.yml"
  if [[ -n ${KD1_BOOTSTRAP_CACHE:-} ]]; then
    mkdir -p "$managed/bootstrap"
    cp "$KD1_BOOTSTRAP_CACHE"/uv-*.whl "$managed/bootstrap/"
  fi
  run enabled
  [[ $(cat "$marker") == "$version" ]]
  node "$bundle/dist/env.js" doctor
  rm -rf -- "$managed/bootstrap"
  stamp=$(stat -c '%i:%y' "$marker")
  HTTPS_PROXY=http://127.0.0.1:1 run restart
  [[ $(stat -c '%i:%y' "$marker") == "$stamp" && ! -d "$managed/bootstrap" ]]
else
  printf '%s\n' '- id: dsh-kd1-anime' '  config:' '    pythonScenes: true' "    python: $work/wheel-env/bin/python" >> "$work/check.yml"
  run unsupported
  echo '未验收：无法建立严格隔离，不允许发布候选包。'
fi
sha256sum --check --quiet "$work/before-files"
find kd1-lessons kd1-experiments -type f -exec sha256sum {} + > "$work/files"
grep -q '/delay.py$' "$work/files"
if [[ $capable == 1 ]]; then
  grep -q '/video.mp4$' "$work/files"
  grep -q '/frame.png$' "$work/files"
fi
dsh plugin --profile kd1-smoke remove dsh-kd1-anime
head -3 "$work/check.yml" > "$work/removed.yml"
mv "$work/removed.yml" "$work/check.yml"
run removed
dsh --profile kd1-smoke --dump-config > "$work/after"
cmp "$work/before" "$work/after"
sha256sum --check --quiet "$work/files"
if [[ -n ${GITHUB_OUTPUT:-} ]]; then
  echo "full_package=$((KD1_FULL_PACKAGE * capable))" >> "$GITHUB_OUTPUT"
  if [[ $KD1_FULL_PACKAGE == 1 && $capable == 1 ]]; then
    mkdir -p "$RUNNER_TEMP/kd1-candidate"
    cp "$work"/*.{tgz,whl} "$RUNNER_TEMP/kd1-candidate/"
  fi
fi
