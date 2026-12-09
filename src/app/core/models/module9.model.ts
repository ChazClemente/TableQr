export interface Module9Ingredient {
  id: string;
  name: string;
  currentStock: number;
  unit: string;
  lowStockThreshold: number;
  updatedAt: Date;
}

export interface Module9RecipeIngredient {
  ingredientId: string;
  requiredQuantity: number;
}

export interface Module9MenuItem {
  id: number;
  name: string;
  category: string;
  price: number;
  recipe: Module9RecipeIngredient[];
}

export type Module9StockLevel = 'ok' | 'low' | 'out';

export interface Module9MenuStatus extends Module9MenuItem {
  isAvailable: boolean;
  /** Portions the current ingredient stock can still make. null = no recipe linked. */
  servings: number | null;
  level: Module9StockLevel;
  limiting?: { name: string; stock: number; unit: string };
  blockingIngredients: { ingredientId: string; name: string; stock: number; required: number }[];
}

export interface Module9AvailabilityEvent {
  id: number;
  menuItemId: number;
  menuItemName: string;
  ingredientId: string | null;
  ingredientName: string;
  eventType: 'suppressed' | 'restored';
  eventTime: Date;
}