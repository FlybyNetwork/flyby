/**
* Error Enum: Error
*/
export declare const Error: {
    /**
     * The room is already away on a session.
     */
    1: {
        message: string;
    };
    2: {
        message: string;
    };
    /**
     * They are not best first, or a place has a lower score than before.
     */
    3: {
        message: string;
    };
};
/**
 * Struct: Winner
 */
export interface Winner {
    /**
     * The player's address on the engine.
     */
    player: Uint8Array;
    /**
     * What the game ranks by: Holdfast's wins, or the most hundredths of an XLM that somebody got out of Outgrow with.
     */
    score: number;
}
