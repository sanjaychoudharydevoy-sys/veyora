"use client";

import * as React from "react";
import { io, Socket } from "socket.io-client";
import { useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/auth-store";
import { SOCKET_EVENTS } from "@veyora/config";
import { NotificationDto } from "@veyora/types";
import { notifyInfo } from "@/lib/notifications";
import { cartKeys, notificationKeys, orderKeys, paymentKeys } from "@/lib/api/query-keys";

interface SocketContextValue {
  socket: Socket | null;
  isConnected: boolean;
}

const SocketContext = React.createContext<SocketContextValue>({
  socket: null,
  isConnected: false,
});

export function SocketProvider({ children }: { children: React.ReactNode }) {
  const [socket, setSocket] = React.useState<Socket | null>(null);
  const [isConnected, setIsConnected] = React.useState(false);
  // Narrow selectors: only re-evaluate on auth status or user ID change, not on full store updates
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();

  React.useEffect(() => {
    // Only connect when authenticated with active session
    if (!isAuthenticated || !userId) {
      if (socket) {
        socket.disconnect();
        setSocket(null);
        setIsConnected(false);
      }
      return;
    }

    const socketUrl =
      process.env.NEXT_PUBLIC_API_URL?.replace("/api/v1", "") || "http://localhost:4000";

    const newSocket = io(socketUrl, {
      withCredentials: true,
      transports: ["websocket", "polling"],
      reconnectionAttempts: 5,
      reconnectionDelay: 2000,
    });

    newSocket.on("connect", () => {
      setIsConnected(true);
      // Recover missed events on connect/reconnect by refetching active payment and order queries
      queryClient.refetchQueries({ queryKey: paymentKeys.all, type: "active" });
      queryClient.refetchQueries({ queryKey: orderKeys.all, type: "active" });
    });

    newSocket.on("disconnect", () => {
      setIsConnected(false);
    });

    // 1. Listen for new personal notifications
    newSocket.on(
      SOCKET_EVENTS.SERVER_TO_CLIENT.NOTIFICATION_NEW,
      (notification: NotificationDto) => {
        notifyInfo(notification.title, notification.message);

        // Refresh queries
        queryClient.invalidateQueries({ queryKey: notificationKeys.all });
        queryClient.invalidateQueries({ queryKey: notificationKeys.unreadCount() });
      }
    );

    // 2. Listen for unread count updates
    newSocket.on(SOCKET_EVENTS.SERVER_TO_CLIENT.NOTIFICATION_UNREAD_COUNT, () => {
      queryClient.invalidateQueries({ queryKey: notificationKeys.unreadCount() });
    });

    // 3. Listen for order status transitions
    newSocket.on(
      SOCKET_EVENTS.SERVER_TO_CLIENT.ORDER_UPDATED,
      (orderData: { orderId?: string; orderNumber?: string; status?: string }) => {
        queryClient.invalidateQueries({ queryKey: orderKeys.all });
        if (orderData?.orderId) {
          queryClient.invalidateQueries({ queryKey: orderKeys.detail(orderData.orderId) });
        }
      }
    );

    // 4. Listen for authoritative payment status updates (persist-before-emit)
    newSocket.on(
      SOCKET_EVENTS.SERVER_TO_CLIENT.PAYMENT_UPDATED,
      (paymentData: { orderId?: string; status?: string }) => {
        if (paymentData?.orderId) {
          queryClient.invalidateQueries({ queryKey: paymentKeys.status(paymentData.orderId) });
        } else {
          queryClient.invalidateQueries({ queryKey: paymentKeys.all });
        }
        queryClient.invalidateQueries({ queryKey: orderKeys.all });
        queryClient.invalidateQueries({ queryKey: cartKeys.current() });
      }
    );

    // 5. Listen for shipment dispatch updates
    newSocket.on(
      SOCKET_EVENTS.SERVER_TO_CLIENT.SHIPMENT_UPDATED,
      (_shipmentData: { trackingNumber: string; status: string }) => {
        queryClient.invalidateQueries({ queryKey: orderKeys.all });
        queryClient.invalidateQueries({ queryKey: ["order-shipments"] });
        queryClient.invalidateQueries({ queryKey: ["public-tracking"] });
      }
    );

    setSocket(newSocket);

    return () => {
      newSocket.disconnect();
    };
  }, [isAuthenticated, userId, queryClient]);

  // Memoize context value to prevent unnecessary re-renders in useSocket() consumers
  const contextValue = React.useMemo(() => ({ socket, isConnected }), [socket, isConnected]);

  return <SocketContext.Provider value={contextValue}>{children}</SocketContext.Provider>;
}

export const useSocket = () => React.useContext(SocketContext);
