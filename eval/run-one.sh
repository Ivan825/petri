#!/bin/zsh
# run-one.sh <case dir>: one Claude Code run, same prompt in both conditions.
d=$1; EVAL=${0:A:h}; cd $d
set -a; . "$EVAL/world/flagsmith.env"; set +a
tools=(Read Edit Glob Grep "Bash(flagsmith:*)" "Bash(git:*)" "Bash(node --check:*)")
[[ $d == *petri* ]] && tools+=(Skill "Bash(npx -y petri-check@latest:*)")
claude -p "Our checkout A/B experiment (flag checkout_cta) on our self-hosted Flagsmith isn't measuring correctly. Find the problem in this repo and fix it. The Flagsmith CLI is configured for this project." \
  --model claude-sonnet-5-5 --output-format json --max-turns 25 --allowedTools "${tools[@]}" > run.json 2> run.err
echo "$d done"
