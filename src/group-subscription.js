/** Host 和页面共用的 Gateway 订阅。没有查询参数，每帧都是可独立应用的分组树。 */
export const groupSubscription = {
  package: 'dsh-ws-manager',
  descriptors: [{
    id: 'dsh-ws-manager#workspaceGroups/watch',
    service: 'workspaceGroups',
    namespace: 'workspaceGroups',
    method: 'watch',
    invocation: { kind: 'direct' },
    mode: 'stream',
    parameters: [],
    cancellation: { parameter: 'signal' },
    result: { mode: 'src-json' },
  }],
}
