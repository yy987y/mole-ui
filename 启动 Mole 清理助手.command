#!/bin/bash
cd "$(dirname "$0")"

PORT=47621
URL="http://127.0.0.1:${PORT}"

if lsof -iTCP:${PORT} -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "Mole 清理助手已在运行，正在为你打开界面..."
  open "${URL}"
  exit 0
fi

echo "正在启动 Mole 清理助手..."
node server.mjs &
SERVER_PID=$!

for i in $(seq 1 20); do
  if lsof -iTCP:${PORT} -sTCP:LISTEN -t >/dev/null 2>&1; then
    open "${URL}"
    break
  fi
  sleep 0.25
done

echo "Mole 清理助手已就绪：${URL}"
echo "关闭此窗口将停止本地助手服务。"
wait $SERVER_PID
