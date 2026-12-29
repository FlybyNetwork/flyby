/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    /**
     * Its open offers could take back more than it holds.
     */
    2: { message: "OwesTooMuch" },
    /**
     * It says that it holds more of a token than the hub has for all sessions.
     */
    3: { message: "NotBacked" },
    /**
     * It has fewer trades than before, or is from an earlier time.
     */
    4: { message: "GoesBack" },
    /**
     * It is from a time that has not come yet.
     */
    5: { message: "TooNew" }
};
