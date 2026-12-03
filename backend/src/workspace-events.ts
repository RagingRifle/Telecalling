import { Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Server as HttpServer } from 'node:http';
import { Server } from 'socket.io';
import { AuthGuard, readToken } from './auth.js';
import type { SessionUser } from './auth.js';

const sessionRoom = (user: SessionUser) => `session:${user.id}:${user.sessionVersion}`;

@Injectable()
export class WorkspaceEvents implements OnModuleDestroy {
  private io?: Server;
  constructor(private readonly auth: AuthGuard) {}

  start(server: HttpServer, origins: string[]) {
    this.io = new Server(server, { cors: { origin: origins }, allowRequest: (request, accept) => accept(null, !request.headers.origin || origins.includes(request.headers.origin)) });
    this.io.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth.token;
        if (typeof token !== 'string') throw new Error();
        const user = await this.auth.loadUser(readToken(token));
        if (user.role === 'PARTNER' || user.mfaSetupRequired) throw new Error();
        socket.data.user = user;
        next();
      } catch { next(new Error('Sign in required')); }
    });
    this.io.on('connection', socket => {
      const user = socket.data.user as SessionUser;
      void socket.join([user.tenantId, sessionRoom(user)]);
    });
  }

  changed(tenantId: string) { this.io?.to(tenantId).emit('workspace:updated'); }
  securityChanged(tenantId: string) {
    const room = this.io?.in(tenantId);
    if (!room) return;
    room.emit('workspace:security');
    void room.fetchSockets().then(sockets => Promise.all(sockets.map(async socket => {
      try {
        if ((await this.auth.loadUser(socket.data.user as SessionUser)).mfaSetupRequired) socket.disconnect(true);
      } catch { socket.disconnect(true); }
    }))).catch(() => undefined);
  }
  revoke(user: SessionUser) { this.io?.in(sessionRoom(user)).disconnectSockets(true); }
  onModuleDestroy() { this.io?.disconnectSockets(true); this.io?.engine?.close(); }
}
