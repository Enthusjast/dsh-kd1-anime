import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'
import { Failure } from '../contracts.js'

export async function workspace(ctx: Context, agent: Agent, signal: AbortSignal, readOnly = false): Promise<string> {
  signal.throwIfAborted()
  if (ctx.workingDirectory.host(agent.session) !== undefined) {
    throw new Failure('remote_workspace', '仅可访问当前本地工作区，不会使用远程同名路径。')
  }
  const policy = ctx.sandboxPolicy.resolve({ session: agent.session })
  if (!readOnly && policy.mode === 'read-only') throw new Failure('read_only', '当前会话只读，无法执行场景。')
  if (!readOnly && policy.mode === 'workspace-write' && !ctx.get('sandbox')) {
    throw new Failure('sandbox_unavailable', '当前会话没有可用的文件沙箱，不能执行场景。')
  }
  // A history lookup must not recreate a deleted workspace through ensure().
  const directory = readOnly ? policy.workspaceRoot : await ctx.workingDirectory.ensure(agent, signal)
  signal.throwIfAborted()
  const current = ctx.sandboxPolicy.resolve({ session: agent.session })
  if (ctx.workingDirectory.host(agent.session) !== undefined || !isAbsolute(directory) ||
      current.workspaceRoot !== directory || (!readOnly && current.mode === 'read-only')) {
    throw new Failure('permission_denied', '工作区或写入权限已变化，请重新选择本地目录。')
  }
  try {
    const path = await realpath(directory)
    signal.throwIfAborted()
    return path
  } catch (error) {
    signal.throwIfAborted()
    if ((error as NodeJS.ErrnoException).code === 'EACCES') throw new Failure('permission_denied', '没有访问实验目录的权限。')
    throw new Failure('workspace_unavailable', '工作目录不存在或无法解析。')
  }
}
