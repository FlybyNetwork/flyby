/**
* Whose oracle it is, which decides how it is asked and when its price is stale.
*/
export type Kind = {
    tag: "Flyby";
    values: void;
} | {
    tag: "Reflector";
    values: void;
} | {
    tag: "RedStone";
    values: void;
} | {
    tag: "Chainlink";
    values: void;
};
/**
 * Struct: Look
 */
export interface Look {
    answers: Array<Answer>;
    /**
     * None when too few are counted.
     */
    median: bigint | null;
}
/**
 * Error Enum: Error
 */
export declare const Error: {
    /**
     * Fewer than three sources have a price that is not stale.
     */
    1: {
        message: string;
    };
    /**
     * Three have one, but not three that agree.
     */
    2: {
        message: string;
    };
};
/**
 * What became of a source's price.
 */
export type State = {
    tag: "Counted";
    values: void;
} | 
/**
 * It did not answer, or not with a price above zero that is from now or before.
 */
{
    tag: "Missing";
    values: void;
} | 
/**
 * Since this second.
 */
{
    tag: "Stale";
    values: readonly [bigint];
} | 
/**
 * Too far from the median.
 */
{
    tag: "Apart";
    values: void;
};
/**
 * Struct: Answer
 */
export interface Answer {
    /**
     * All zero if it is missing.
     */
    last: PriceData;
    source: Source;
    state: State;
}
/**
 * Struct: Source
 */
export interface Source {
    address: string;
    kind: Kind;
}
/**
 * Struct: PriceData
 */
export interface PriceData {
    price: bigint;
    timestamp: bigint;
}
