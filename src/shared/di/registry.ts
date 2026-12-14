/**
 * 轻量级依赖注入容器
 * 支持懒加载、生命周期管理和作用域隔离
 */

export interface ServiceRegistry {
  /**
   * 注册服务工厂函数
   * @param token 服务标识符
   * @param factory 工厂函数，首次解析时调用
   */
  register<T>(token: symbol, factory: () => T): void;

  /**
   * 解析服务实例
   * @param token 服务标识符
   * @returns 服务实例，首次调用时执行工厂函数
   */
  resolve<T>(token: symbol): T;

  /**
   * 检查服务是否已注册
   * @param token 服务标识符
   */
  has(token: symbol): boolean;

  /**
   * 释放特定服务实例
   * @param token 服务标识符
   */
  dispose(token: symbol): void;

  /**
   * 重置所有服务，清理实例缓存
   */
  reset(): void;
}

interface ServiceEntry<T = unknown> {
  factory: () => T;
  instance?: T;
  resolved: boolean;
}

interface Disposable {
  dispose(): void;
}

const isDisposable = (value: unknown): value is Disposable =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Disposable).dispose === 'function';

function formatResolveError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function disposeServiceInstance(instance: unknown, token: symbol, scope: string): void {
  if (!isDisposable(instance)) {
    return;
  }
  try {
    instance.dispose();
  } catch (error) {
    console.warn(`[${scope}] Error disposing service`, token.toString(), error);
  }
}

export class DefaultServiceRegistry implements ServiceRegistry {
  private services = new Map<symbol, ServiceEntry<unknown>>();

  register<T>(token: symbol, factory: () => T): void {
    if (this.services.has(token)) {
      console.warn('[ServiceRegistry] Overriding existing service registration', token.toString());
    }

    this.services.set(token, {
      factory,
      resolved: false
    });
  }

  resolve<T>(token: symbol): T {
    const entry = this.services.get(token);
    if (!entry) {
      throw new Error(`[ServiceRegistry] Service not registered: ${token.toString()}`);
    }

    if (!entry.resolved) {
      try {
        entry.instance = entry.factory();
        entry.resolved = true;
      } catch (error) {
        throw new Error(
          `[ServiceRegistry] Failed to resolve service ${token.toString()}: ${formatResolveError(error)}`
        );
      }
    }

    return entry.instance as T;
  }

  has(token: symbol): boolean {
    return this.services.has(token);
  }

  dispose(token: symbol): void {
    const entry = this.services.get(token);
    if (entry && entry.resolved) {
      disposeServiceInstance(entry.instance, token, 'ServiceRegistry');
      entry.instance = undefined;
      entry.resolved = false;
    }
  }

  reset(): void {
    // 先dispose所有已解析的服务
    for (const [token] of this.services) {
      this.dispose(token);
    }

    // 清空注册表
    this.services.clear();
  }
}

/**
 * 创建新的服务注册表实例
 */
export function createServiceRegistry(): ServiceRegistry {
  return new DefaultServiceRegistry();
}

/**
 * 作用域服务注册表，支持父级回退
 */
export class ScopedServiceRegistry implements ServiceRegistry {
  private localServices = new Map<symbol, ServiceEntry<unknown>>();

  constructor(private parent?: ServiceRegistry) {}

  register<T>(token: symbol, factory: () => T): void {
    this.localServices.set(token, {
      factory,
      resolved: false
    });
  }

  resolve<T>(token: symbol): T {
    // 优先从本地作用域解析
    const localEntry = this.localServices.get(token);
    if (localEntry) {
      if (!localEntry.resolved) {
        try {
          localEntry.instance = localEntry.factory();
          localEntry.resolved = true;
        } catch (error) {
          throw new Error(
            `[ScopedServiceRegistry] Failed to resolve local service ${token.toString()}: ${formatResolveError(error)}`
          );
        }
      }
      return localEntry.instance as T;
    }

    // 回退到父级注册表
    if (this.parent) {
      return this.parent.resolve<T>(token);
    }

    throw new Error(`[ScopedServiceRegistry] Service not registered: ${token.toString()}`);
  }

  has(token: symbol): boolean {
    return this.localServices.has(token) || (this.parent?.has(token) ?? false);
  }

  dispose(token: symbol): void {
    const entry = this.localServices.get(token);
    if (entry && entry.resolved) {
      disposeServiceInstance(entry.instance, token, 'ScopedServiceRegistry');
      entry.instance = undefined;
      entry.resolved = false;
    }
  }

  reset(): void {
    // 只重置本地作用域的服务
    for (const [token] of this.localServices) {
      this.dispose(token);
    }
    this.localServices.clear();
  }

  /**
   * 释放整个作用域，包括所有本地服务
   */
  disposeScope(): void {
    this.reset();
  }
}

/**
 * 创建作用域服务注册表
 * @param parent 父级注册表，用于服务回退
 */
export function createScopedRegistry(parent?: ServiceRegistry): ScopedServiceRegistry {
  return new ScopedServiceRegistry(parent);
}
