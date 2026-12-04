/** 技能模块共用的最小 KV 形状（与宿主 AgentKvPort 同形，避免反向依赖插件包） */
export interface AgentKvPort {
  get<T = unknown>(type: string, key: string): Promise<T | undefined>
  set(type: string, key: string, value: unknown): Promise<void>
}

