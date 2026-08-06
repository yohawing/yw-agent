$ErrorActionPreference = "Stop"

# Run ywa from sources, with the pi backend also resolved from this repo's sources.
# Usage: ./ywa-test.ps1 run <role> [--task <file>] ["task text"] [--model <id>] [--provider <name>] ...
# Provider/model are passed straight through; set the matching API key env var yourself.

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# pi reads API keys from the environment and does not load dotenv itself, so load
# .env.local here (KEY=VALUE lines) before spawning. Existing env vars take precedence.
$envFile = Join-Path $scriptDir ".env.local"
if (Test-Path -LiteralPath $envFile) {
	foreach ($raw in Get-Content -LiteralPath $envFile) {
		$line = $raw.Trim()
		if (-not $line -or $line.StartsWith("#")) { continue }
		$idx = $line.IndexOf("=")
		if ($idx -lt 1) { continue }
		$name = $line.Substring(0, $idx).Trim()
		$value = $line.Substring($idx + 1).Trim()
		if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
			$value = $value.Substring(1, $value.Length - 2)
		}
		if ($name -and -not (Test-Path "Env:$name")) { Set-Item -Path "Env:$name" -Value $value }
	}
}

$tsxBin = Join-Path $scriptDir "node_modules/.bin/tsx.cmd"
if (-not (Test-Path -LiteralPath $tsxBin)) {
	throw "tsx not found at $tsxBin. Run 'npm install --ignore-scripts' from the repo root first."
}

$piCli = Join-Path $scriptDir "packages/coding-agent/src/cli.ts"
$ywaCli = Join-Path $scriptDir "packages/ywa/src/cli.ts"

# Make ywa spawn pi via `node --import tsx <pi cli>`, using the root tsconfig so the
# workspace path aliases (@earendil-works/*) resolve to TypeScript sources (no build needed).
# tsx is passed as an absolute file URL (not the bare "tsx" specifier) because the worker's
# cwd may be another repo with no node_modules/tsx; bare specifiers resolve from the child cwd.
$tsxLoaderUrl = ([System.Uri](Join-Path $scriptDir "node_modules/tsx/dist/loader.mjs")).AbsoluteUri
$env:YWA_PI_BIN = "node"
$env:TSX_TSCONFIG_PATH = Join-Path $scriptDir "tsconfig.json"
$env:YWA_PI_PREFIX_ARGS = (ConvertTo-Json -Compress @("--import", $tsxLoaderUrl, $piCli))

& $tsxBin $ywaCli @args
exit $LASTEXITCODE
