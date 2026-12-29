/**
* Error Enum: Error
*/
export declare const Error: {
    1: {
        message: string;
    };
};
/**
 * Struct: Offer
 */
export interface Offer {
    buy_price: number;
    buy_token: string;
    sell_price: number;
    sell_token: string;
    seller: string;
}
/**
 * Struct: Prices
 */
export interface Prices {
    buy_price: number;
    sell_price: number;
}
