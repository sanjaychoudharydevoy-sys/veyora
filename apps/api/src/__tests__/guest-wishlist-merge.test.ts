import { describe, it, expect, vi, beforeEach } from "vitest";
import { Types } from "mongoose";
import { wishlistService } from "../modules/wishlist/services/wishlist.service";
import { Wishlist } from "../modules/wishlist/models/wishlist.model";

describe("WishlistService.mergeGuestWishlistToUser", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("merges guest wishlist items into user wishlist without duplicating existing items", async () => {
    const userId = new Types.ObjectId().toString();
    const guestId = "11111111-1111-4111-8111-111111111111";
    const sharedProd = new Types.ObjectId();
    const guestOnlyProd = new Types.ObjectId();

    const claimedGuestWishlist = {
      _id: new Types.ObjectId(),
      guestId: `merging:${guestId}`,
      userId: null,
      items: [
        { productId: sharedProd, addedAt: new Date() },
        { productId: guestOnlyProd, addedAt: new Date() },
      ],
      save: vi.fn(),
    };

    const userWishlist = {
      _id: new Types.ObjectId(),
      userId: new Types.ObjectId(userId),
      guestId: null,
      items: [{ productId: sharedProd, addedAt: new Date() }],
      save: vi.fn().mockResolvedValue(undefined),
    };

    vi.spyOn(Wishlist, "findOneAndUpdate").mockResolvedValueOnce(claimedGuestWishlist as never);
    vi.spyOn(Wishlist, "findOne").mockResolvedValueOnce(userWishlist as never);
    const deleteSpy = vi.spyOn(Wishlist, "deleteOne").mockResolvedValueOnce({} as never);

    await wishlistService.mergeGuestWishlistToUser(userId, guestId);

    expect(userWishlist.items).toHaveLength(2);
    expect(userWishlist.items.map((i) => i.productId.toString())).toEqual([
      sharedProd.toString(),
      guestOnlyProd.toString(),
    ]);
    expect(userWishlist.save).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith({ _id: claimedGuestWishlist._id });
  });

  it("assigns guest wishlist directly to user when user has no existing wishlist", async () => {
    const userId = new Types.ObjectId().toString();
    const guestId = "22222222-2222-4222-8222-222222222222";

    const claimedGuestWishlist = {
      _id: new Types.ObjectId(),
      guestId: `merging:${guestId}`,
      userId: null as Types.ObjectId | null,
      items: [{ productId: new Types.ObjectId(), addedAt: new Date() }],
      save: vi.fn().mockResolvedValue(undefined),
    };

    vi.spyOn(Wishlist, "findOneAndUpdate").mockResolvedValueOnce(claimedGuestWishlist as never);
    vi.spyOn(Wishlist, "findOne").mockResolvedValueOnce(null);

    await wishlistService.mergeGuestWishlistToUser(userId, guestId);

    expect(claimedGuestWishlist.userId?.toString()).toBe(userId);
    expect(claimedGuestWishlist.guestId).toBeNull();
    expect(claimedGuestWishlist.save).toHaveBeenCalledTimes(1);
  });
});
