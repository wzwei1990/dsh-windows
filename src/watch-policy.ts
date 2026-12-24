/** 陪看场景策略：默认只陪看视频与游戏，其它办公/聊天/开发窗口安静待机；可按用户命令动态修改并持久化。 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isMediaWindow } from './wininfo.js'

export type WatchScene = 'video' | 'game' | 'other'
export type SceneKind = WatchScene | 'unknown'

export interface WatchPolicy {
  scenes: WatchScene[]
  allowProcesses: string[]
  allowTitles: string[]
}

export const DEFAULT_WATCH_POLICY: WatchPolicy = {
  scenes: ['video', 'game'],
  allowProcesses: [],
  allowTitles: [],
}

const VALID_SCENES = new Set<WatchScene>(['video', 'game', 'other'])

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(item => String(item ?? '').trim()).filter(item => item !== ''))].slice(0, 50)
}

export function normalizeWatchPolicy(input: unknown, fallback: WatchPolicy = DEFAULT_WATCH_POLICY): WatchPolicy {
  if (input === null || typeof input !== 'object') return { ...fallback, scenes: [...fallback.scenes], allowProcesses: [...fallback.allowProcesses], allowTitles: [...fallback.allowTitles] }
  const raw = input as { scenes?: unknown; allowProcesses?: unknown; allowTitles?: unknown }
  const scenes = Array.isArray(raw.scenes)
    ? [...new Set(raw.scenes.map(item => String(item).toLowerCase()).filter((item): item is WatchScene => VALID_SCENES.has(item as WatchScene)))]
    : [...fallback.scenes]
  return {
    scenes,
    allowProcesses: raw.allowProcesses === undefined ? [...fallback.allowProcesses] : cleanList(raw.allowProcesses),
    allowTitles: raw.allowTitles === undefined ? [...fallback.allowTitles] : cleanList(raw.allowTitles),
  }
}

export function loadWatchPolicySync(file: string): WatchPolicy {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    return normalizeWatchPolicy(parsed)
  } catch {
    return normalizeWatchPolicy(DEFAULT_WATCH_POLICY)
  }
}

export function saveWatchPolicySync(file: string, policy: WatchPolicy): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(policy, null, 2) + '\n', 'utf8')
  } catch {
    // 写入失败时至少本次运行仍使用内存里的策略
  }
}

/** 用户白名单：进程名或标题片段命中就允许（可在非 video/game 场景显式放行，如微信）。 */
export function isPolicyWhitelisted(policy: WatchPolicy, process: string, title: string): boolean {
  const proc = process.trim().toLowerCase()
  const t = title.trim().toLowerCase()
  if (proc !== '' && policy.allowProcesses.some(item => item.toLowerCase() === proc || proc.includes(item.toLowerCase()))) return true
  if (t !== '' && policy.allowTitles.some(item => t.includes(item.toLowerCase()))) return true
  return false
}

/** 这些是明显的办公/聊天/开发/系统窗口：未白名单且不是媒体页面时，不必截图也不必调用模型。 */
const NON_WATCH_PROCESS_RE = /^(chrome|msedge|firefox|brave|opera|wps|et|wpp|winword|excel|powerpnt|notepad\+\+|notepad|code|cursor|windsurf|idea64|idea|pycharm64|pycharm|webstorm64|eclipse|java|javaw|explorer|powershell|pwsh|cmd|windowsterminal|conhost|xshell|xftp|dbx|springtoolsoverlay|springtoolstudio|springtools|springtool|weixin|wechat|qq|telegram|discord|slack|teams|ms-teams|systemsettings|applicationframehost|textinputhost|snippingtool|search|taskmgr|mmc|regedit|openvpn-gui|nvidia overlay|ptm\d+sm)$/i

export interface PrefilterResult {
  candidate: boolean
  reason: string
}

/**
 * 截图前的轻量预筛：媒体播放器/视频站点标题/白名单直接进入观察；明显办公聊天开发窗口直接跳过；
 * 未知进程（可能是游戏）放行给画面模型做 sceneKind 分类，再由策略门决定是否真的记录/发言。
 */
export function prefilterWatchCandidate(policy: WatchPolicy, process: string, title: string): PrefilterResult {
  if (isPolicyWhitelisted(policy, process, title)) return { candidate: true, reason: 'whitelisted' }
  if (isMediaWindow(process, title)) return { candidate: true, reason: 'media-window' }
  if (NON_WATCH_PROCESS_RE.test(process.trim())) return { candidate: false, reason: 'non-watch-app:' + process.trim() }
  return { candidate: true, reason: 'classify-unknown-app' }
}

export function isSceneAllowed(policy: WatchPolicy, scene: SceneKind): boolean {
  const effective: WatchScene = scene === 'unknown' ? 'other' : scene
  return policy.scenes.includes(effective)
}

/** 从设置页的三个逗号分隔字段构造陪看策略（空 scenes = 不陪看任何场景）。 */
export function watchPolicyFromSettings(scenes: string, allowProcesses: string, allowTitles: string): WatchPolicy {
  const split = (value: string): string[] => [...new Set(String(value ?? '').split(/[,，\n]+/).map(item => item.trim()).filter(item => item !== ''))]
  return normalizeWatchPolicy({
    scenes: split(scenes).map(item => item.toLowerCase()),
    allowProcesses: split(allowProcesses),
    allowTitles: split(allowTitles),
  })
}
