import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Inicialização com o Windows no app instalado como pacote (Store ou pacote local).
 *
 * Num pacote MSIX a entrada "Run" do registro não serve: a escrita do app em HKCU é
 * virtualizada (o Windows não a vê no boot) e o caminho do executável muda a cada versão.
 * O jeito certo é a StartupTask declarada no manifesto (build/appx-extensions.xml),
 * que o Windows abre pelo pacote, sem caminho de pasta. Ela vem desligada.
 *
 * A API (WinRT StartupTask) só responde para um processo com a identidade do APLICATIVO
 * do pacote; um PowerShell filho do app não a tem (erro 0x80070490). Por isso o comando
 * roda via Invoke-CommandInDesktopPackage, que abre o PowerShell dentro do pacote, e o
 * resultado volta por um arquivo na pasta de dados do app.
 */
export type StartupTaskState = 'Enabled' | 'Disabled' | 'DisabledByUser' | 'DisabledByPolicy' | 'EnabledByPolicy' | 'error';

const PACKAGE_NAME = 'MatheusMunhoz.RiftCompanion';
const APP_ID = 'RiftCompanion';
const TASK_ID = 'RiftCompanionStartup';
const KNOWN = ['Enabled', 'Disabled', 'DisabledByUser', 'DisabledByPolicy', 'EnabledByPolicy'];

const encode = (script: string) => Buffer.from(script, 'utf16le').toString('base64');

function innerScript(mode: 'enable' | 'disable' | 'status', outFile: string): string {
  const action =
    mode === 'enable'
      ? '$state = Await ($task.RequestEnableAsync()) ([Windows.ApplicationModel.StartupTaskState])'
      : mode === 'disable'
        ? '$task.Disable(); $state = $task.State'
        : '$state = $task.State';
  return `
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.ApplicationModel.StartupTask, Windows.ApplicationModel, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' } | Select-Object -First 1
  function Await($op, [type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result }
  $task = Await ([Windows.ApplicationModel.StartupTask]::GetAsync('${TASK_ID}')) ([Windows.ApplicationModel.StartupTask])
  ${action}
  $result = "$state"
} catch { $result = "error: $($_.Exception.Message)" }
Set-Content -LiteralPath '${outFile.replace(/'/g, "''")}' -Value $result -Encoding UTF8
`;
}

function outerScript(inner: string): string {
  return `
$ErrorActionPreference = 'Stop'
$pkg = Get-AppxPackage -Name '${PACKAGE_NAME}' | Select-Object -First 1
if (-not $pkg) { Write-Output 'error: pacote não encontrado'; exit }
Invoke-CommandInDesktopPackage -PackageFamilyName $pkg.PackageFamilyName -AppId '${APP_ID}' -Command 'powershell.exe' -Args '-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand ${encode(inner)}'
Write-Output 'started'
`;
}

/** Liga, desliga ou só lê a inicialização do pacote. Nunca lança: erro vira 'error' (com o motivo). */
export async function setStartupTask(
  mode: 'enable' | 'disable' | 'status',
  dataDir: string,
): Promise<{ state: StartupTaskState; detail: string }> {
  const outFile = path.join(dataDir, 'startup-task.txt');
  await rm(outFile, { force: true }).catch(() => undefined);
  const launched = await new Promise<string>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encode(outerScript(innerScript(mode, outFile)))],
      { windowsHide: true, timeout: 20_000 },
      (error, stdout) => resolve(error ? `error: ${error.message}` : String(stdout ?? '').trim()),
    );
  });
  if (!launched.endsWith('started')) return { state: 'error', detail: launched || 'sem resposta' };
  // O PowerShell de dentro do pacote escreve o resultado; espera até ~15 s.
  for (let attempt = 0; attempt < 30; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    const text = await readFile(outFile, 'utf8').catch(() => null);
    if (text === null) continue;
    const value = text.replace(/^﻿/, '').trim();
    await rm(outFile, { force: true }).catch(() => undefined);
    return KNOWN.includes(value) ? { state: value as StartupTaskState, detail: value } : { state: 'error', detail: value };
  }
  return { state: 'error', detail: 'sem resposta do PowerShell dentro do pacote' };
}
