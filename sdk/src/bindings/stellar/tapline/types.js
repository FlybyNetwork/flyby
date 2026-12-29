/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    2: { message: "NotAllowed" },
    /**
     * Open taps could win more than the market holds.
     */
    3: { message: "OwesTooMuch" },
    /**
     * The market says that it holds more dollars than the hub has for all sessions.
     */
    4: { message: "NotBacked" },
    /**
     * A total fell, or the prices end before those that are here. The same ones may come again.
     */
    5: { message: "GoesBack" },
    /**
     * The lowest or the highest price is too far from the guard's.
     */
    6: { message: "TooFar" },
    /**
     * The prices end at a time that has not come yet.
     */
    7: { message: "TooNew" }
};
