import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { render, screen, waitFor, act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAuthStore } from "../stores/auth-store";
import { AuthProvider } from "../providers/auth-provider";
import { apiClient, ApiClientError } from "../lib/api/api-client";
import { authApi } from "../lib/api/auth-api";
import { cartApi } from "../lib/api/cart-api";
import { wishlistApi } from "../lib/api/wishlist-api";
import { checkoutApi } from "../lib/api/checkout-api";
import { useCart } from "../lib/hooks/use-cart";
import { useWishlist } from "../lib/hooks/use-wishlist";
import { useOrders } from "../lib/hooks/use-orders";
import { getQueryClient, clearQueryClient } from "../lib/api/query-client";
import { cartKeys, wishlistKeys, orderKeys, getAuthQueryScope } from "../lib/api/query-keys";
import { AuthUser, CartDto, WishlistDto, OrderDto } from "@veyora/types";
import WishlistPage from "../app/wishlist/page";
import CustomerOrdersPage from "../app/orders/page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/orders",
  useSearchParams: () => new URLSearchParams(),
}));

const customerA: AuthUser = {
  id: "user-a",
  email: "a@veyora.com",
  firstName: "Ananya",
  lastName: "Rao",
  role: "customer",
  permissions: [],
  isEmailVerified: true,
};

const customerB: AuthUser = {
  id: "user-b",
  email: "b@veyora.com",
  firstName: "Meera",
  lastName: "Kapoor",
  role: "customer",
  permissions: [],
  isEmailVerified: true,
};

const makeCart = (id: string, title: string, userId?: string): CartDto => ({
  id,
  userId,
  items: [
    {
      id: `item-${id}`,
      productId: `prod-${id}`,
      sku: `SKU-${id}`,
      title,
      slug: `slug-${id}`,
      price: 2499,
      quantity: 1,
      maxStock: 10,
      isAvailable: true,
    },
  ],
  totals: {
    subtotal: 2499,
    discount: 0,
    shipping: 0,
    estimatedTax: 0,
    total: 2499,
    itemCount: 1,
    freeShippingThreshold: 150,
    amountToFreeShipping: 0,
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const makeWishlist = (id: string, title: string, userId?: string): WishlistDto => ({
  id,
  userId,
  items: [
    {
      id: `prod-${id}`,
      productId: `prod-${id}`,
      title,
      slug: `slug-${id}`,
      price: 1999,
      stock: 5,
      isAvailable: true,
      addedAt: new Date().toISOString(),
    },
  ],
  itemCount: 1,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const makeOrder = (id: string, orderNumber: string): OrderDto => {
  const addr = {
    id: "addr-1",
    firstName: "Ananya",
    lastName: "Rao",
    phone: "9876543210",
    street: "12 Heritage Lane",
    city: "Jaipur",
    state: "RJ",
    postalCode: "302001",
    country: "India",
    isDefault: true,
  };
  return {
    id,
    orderNumber,
    userId: customerA.id,
    customerEmail: customerA.email,
    customerName: "Ananya Rao",
    status: "confirmed",
    items: [
      {
        id: "oi-1",
        productId: "prod-1",
        sku: "SKU-1",
        title: "Emerald Silk Anarkali",
        price: 4999,
        quantity: 1,
        subtotal: 4999,
      },
    ],
    shippingAddress: addr,
    billingAddress: addr,
    shippingMethod: "standard",
    shippingCost: 0,
    subtotal: 4999,
    discount: 0,
    tax: 0,
    total: 4999,
    statusHistory: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
};

function createWrapper(qc?: QueryClient) {
  const client =
    qc ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe("Customer Data Persistence Across Refresh — Regression Suite", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearQueryClient();
    useAuthStore.setState({
      status: "initializing",
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isLoading: true,
      error: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("1. does NOT fetch cart, wishlist, or orders while auth status is 'initializing' and keeps isLoading true", () => {
    const getCartSpy = vi.spyOn(cartApi, "getCart");
    const getWishlistSpy = vi.spyOn(wishlistApi, "getWishlist");
    const listOrdersSpy = vi.spyOn(checkoutApi, "listOrders");

    const wrapper = createWrapper();
    const { result: cartRes } = renderHook(() => useCart(), { wrapper });
    const { result: wishlistRes } = renderHook(() => useWishlist(), { wrapper });
    const { result: ordersRes } = renderHook(() => useOrders(), { wrapper });

    expect(getCartSpy).not.toHaveBeenCalled();
    expect(getWishlistSpy).not.toHaveBeenCalled();
    expect(listOrdersSpy).not.toHaveBeenCalled();

    expect(cartRes.current.isLoading).toBe(true);
    expect(wishlistRes.current.isLoading).toBe(true);
    expect(ordersRes.current.isLoading).toBe(true);
  });

  it("2. authenticated cart, wishlist, and orders survive refresh once AuthProvider restores session", async () => {
    vi.spyOn(authApi, "refreshToken").mockResolvedValueOnce({
      user: customerA,
      accessToken: "fresh-token-a",
      expiresIn: 900,
    });
    const getCartSpy = vi
      .spyOn(cartApi, "getCart")
      .mockResolvedValueOnce(makeCart("c-a", "Customer A Kurti", customerA.id));
    const getWishlistSpy = vi
      .spyOn(wishlistApi, "getWishlist")
      .mockResolvedValueOnce(makeWishlist("w-a", "Customer A Lehenga", customerA.id));
    const listOrdersSpy = vi
      .spyOn(checkoutApi, "listOrders")
      .mockResolvedValueOnce([makeOrder("ord-1", "VY-2026-001")]);

    const qc = getQueryClient();
    function Probe() {
      const { items: cartItems } = useCart();
      const { items: wishlistItems } = useWishlist();
      const { orders } = useOrders();
      return (
        <div>
          <span data-testid="cart-title">{cartItems[0]?.title ?? "none"}</span>
          <span data-testid="wishlist-title">{wishlistItems[0]?.title ?? "none"}</span>
          <span data-testid="order-num">{orders[0]?.orderNumber ?? "none"}</span>
        </div>
      );
    }

    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("cart-title")).toHaveTextContent("Customer A Kurti");
      expect(screen.getByTestId("wishlist-title")).toHaveTextContent("Customer A Lehenga");
      expect(screen.getByTestId("order-num")).toHaveTextContent("VY-2026-001");
    });

    expect(getCartSpy).toHaveBeenCalledTimes(1);
    expect(getWishlistSpy).toHaveBeenCalledTimes(1);
    expect(listOrdersSpy).toHaveBeenCalledTimes(1);
  });

  it("3. guest cart and guest wishlist persist after refresh when AuthProvider resolves unauthenticated (401)", async () => {
    vi.spyOn(authApi, "refreshToken").mockRejectedValueOnce(
      new ApiClientError("No refresh cookie", 401, "UNAUTHORIZED")
    );
    const getCartSpy = vi
      .spyOn(cartApi, "getCart")
      .mockResolvedValueOnce(makeCart("c-guest", "Guest Mulmul Kurti"));
    const getWishlistSpy = vi
      .spyOn(wishlistApi, "getWishlist")
      .mockResolvedValueOnce(makeWishlist("w-guest", "Guest Dupatta"));
    const listOrdersSpy = vi.spyOn(checkoutApi, "listOrders");

    const qc = getQueryClient();
    function Probe() {
      const { items: cartItems } = useCart();
      const { items: wishlistItems } = useWishlist();
      const { orders } = useOrders();
      return (
        <div>
          <span data-testid="cart-title">{cartItems[0]?.title ?? "none"}</span>
          <span data-testid="wishlist-title">{wishlistItems[0]?.title ?? "none"}</span>
          <span data-testid="orders-count">{orders.length}</span>
        </div>
      );
    }

    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("cart-title")).toHaveTextContent("Guest Mulmul Kurti");
      expect(screen.getByTestId("wishlist-title")).toHaveTextContent("Guest Dupatta");
    });

    expect(getCartSpy).toHaveBeenCalledTimes(1);
    expect(getWishlistSpy).toHaveBeenCalledTimes(1);
    // Guests must not trigger authenticated orders endpoint
    expect(listOrdersSpy).not.toHaveBeenCalled();
  });

  it("4. failed session restoration (network/500) sets 'error' status and does not fetch fake empty data", async () => {
    vi.spyOn(authApi, "refreshToken").mockRejectedValueOnce(
      new ApiClientError("Network down", 0, "NETWORK_ERROR")
    );
    const getCartSpy = vi.spyOn(cartApi, "getCart");
    const getWishlistSpy = vi.spyOn(wishlistApi, "getWishlist");

    const qc = getQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <AuthProvider>
          <div />
        </AuthProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe("error");
    });

    const wrapper = createWrapper(qc);
    renderHook(() => useCart(), { wrapper });
    renderHook(() => useWishlist(), { wrapper });

    expect(getCartSpy).not.toHaveBeenCalled();
    expect(getWishlistSpy).not.toHaveBeenCalled();
  });

  it("5. concurrent AuthProvider and apiClient.refreshSession share one single-flight /auth/refresh call", async () => {
    let resolveRefresh!: (v: { user: AuthUser; accessToken: string; expiresIn: number }) => void;
    const refreshPromise = new Promise<{
      user: AuthUser;
      accessToken: string;
      expiresIn: number;
    }>((r) => {
      resolveRefresh = r;
    });
    const refreshSpy = vi.spyOn(authApi, "refreshToken").mockReturnValueOnce(refreshPromise);

    const p1 = apiClient.refreshSession();
    const p2 = apiClient.refreshSession();

    expect(refreshSpy).toHaveBeenCalledTimes(1);

    resolveRefresh({ user: customerA, accessToken: "single-flight-jwt", expiresIn: 900 });
    const [t1, t2] = await Promise.all([p1, p2]);
    expect(t1).toBe("single-flight-jwt");
    expect(t2).toBe("single-flight-jwt");
  });

  it("6. switching accounts isolates query keys and never leaks previous customer data", async () => {
    const scopeA = getAuthQueryScope(true, customerA.id);
    const scopeB = getAuthQueryScope(true, customerB.id);
    expect(scopeA).not.toBe(scopeB);
    expect(cartKeys.current(scopeA)).not.toEqual(cartKeys.current(scopeB));
    expect(wishlistKeys.current(scopeA)).not.toEqual(wishlistKeys.current(scopeB));
    expect(orderKeys.list(scopeA)).not.toEqual(orderKeys.list(scopeB));

    const qc = getQueryClient();
    const getCartSpy = vi.spyOn(cartApi, "getCart").mockImplementation(async () => {
      const uid = useAuthStore.getState().user?.id;
      if (uid === customerA.id) return makeCart("c-a", "A's Silk Saree", customerA.id);
      if (uid === customerB.id) return makeCart("c-b", "B's Velvet Lehenga", customerB.id);
      return makeCart("c-guest", "Empty Guest Cart");
    });

    const wrapper = createWrapper(qc);
    act(() => {
      useAuthStore.getState().setAuth(customerA, "tok-a");
    });

    const { result, rerender } = renderHook(() => useCart(), { wrapper });
    await waitFor(() => {
      expect(result.current.items[0]?.title).toBe("A's Silk Saree");
    });

    // Logout & switch to Customer B
    act(() => {
      useAuthStore.getState().clearAuth();
    });
    expect(qc.getQueryData(cartKeys.current(scopeA))).toBeUndefined();

    act(() => {
      useAuthStore.getState().setAuth(customerB, "tok-b");
    });
    rerender();

    await waitFor(() => {
      expect(result.current.items[0]?.title).toBe("B's Velvet Lehenga");
    });
    expect(getCartSpy).toHaveBeenCalled();
  });

  it("7. AbortSignal is forwarded to API calls so cancelled/late responses do not overwrite state", async () => {
    const getCartSpy = vi
      .spyOn(cartApi, "getCart")
      .mockResolvedValueOnce(makeCart("c-sig", "Signal Cart", customerA.id));

    act(() => {
      useAuthStore.getState().setAuth(customerA, "tok-a");
    });

    const wrapper = createWrapper();
    const { result } = renderHook(() => useCart(), { wrapper });

    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });
    expect(getCartSpy.mock.calls[0]?.[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("8. network failure on WishlistPage and CustomerOrdersPage shows error + retry UI instead of fake empty state", async () => {
    vi.spyOn(wishlistApi, "getWishlist").mockRejectedValue(
      new ApiClientError("Service unavailable", 503, "SERVICE_UNAVAILABLE")
    );
    vi.spyOn(checkoutApi, "listOrders").mockRejectedValue(
      new ApiClientError("Service unavailable", 503, "SERVICE_UNAVAILABLE")
    );

    act(() => {
      useAuthStore.getState().setAuth(customerA, "tok-a");
    });

    const wrapper = createWrapper();
    render(<WishlistPage />, { wrapper });

    await waitFor(() => {
      expect(screen.getByTestId("wishlist-error-state")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
    });

    render(<CustomerOrdersPage />, { wrapper: createWrapper() });

    await waitFor(() => {
      expect(screen.getByTestId("orders-error-state")).toBeInTheDocument();
    });
  });
});
