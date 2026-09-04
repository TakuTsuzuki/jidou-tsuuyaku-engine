import { spawnSync } from 'node:child_process'

const configured = spawnSync('git', ['config', '--local', 'core.hooksPath', '.githooks'], {
  stdio: 'inherit'
})

if (configured.status !== 0) {
  console.error('Git hookの設定に失敗しました。秘密情報を検査できないためpushしないでください。')
  process.exit(configured.status ?? 1)
}

console.log('Git pre-push secret scanを有効化しました(.githooks/pre-push)。')
