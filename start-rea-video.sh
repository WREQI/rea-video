#!/bin/sh
# rea-video 是 CLI，没有常驻 Web 面板。
# 本脚本只做环境清理后的自检 / --help，方便和其它 start-*.sh 对齐。
set -e
cd "$(dirname "$0")"

PY=python3
if [ -x .venv/bin/python ]; then
  PY=.venv/bin/python
elif ! command -v python3 >/dev/null 2>&1; then
  PY=python
fi

echo "rea-video 没有 localhost 工作台；DSH 侧栏默认打开 GitHub 仓库页。"
echo "本机 CLI："

if "$PY" -c "import rea_video" 2>/dev/null; then
  exec env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy \
     -u NO_PROXY -u no_proxy -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY \
     -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_API_KEY \
     -u CLAUDE_CODE_OAUTH_TOKEN \
     -u ARK_API_KEY -u XAI_API_KEY -u GEMINI_API_KEY -u VIDU_API_KEY \
     -u DASHSCOPE_API_KEY -u MINIMAX_API_KEY -u AGNES_API_KEY \
     -u OPENAI_API_KEY -u GOOGLE_APPLICATION_CREDENTIALS "$PY" -m rea_video --help || exec env -u HTTP_PROXY -u HTTPS_PROXY -u http_proxy -u https_proxy \
     -u NO_PROXY -u no_proxy -u ALL_PROXY -u all_proxy -u NODE_USE_ENV_PROXY \
     -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_API_KEY \
     -u CLAUDE_CODE_OAUTH_TOKEN \
     -u ARK_API_KEY -u XAI_API_KEY -u GEMINI_API_KEY -u VIDU_API_KEY \
     -u DASHSCOPE_API_KEY -u MINIMAX_API_KEY -u AGNES_API_KEY \
     -u OPENAI_API_KEY -u GOOGLE_APPLICATION_CREDENTIALS rea-video --help || true
else
  echo "尚未安装。示例："
  echo "  python3 -m venv .venv && .venv/bin/pip install -e ."
  echo "  .venv/bin/rea-video --help"
fi
