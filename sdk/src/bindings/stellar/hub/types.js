/**
 * Error Enum: Error
 */
export const Error = {
    1: { message: "BadSigners" },
    2: { message: "NoOperator" },
    3: { message: "BadAmount" },
    4: { message: "OverCap" },
    5: { message: "NothingDue" },
    6: { message: "Underfunded" },
    7: { message: "NotEnoughSignatures" },
    8: { message: "BadSignatureOrder" },
    9: { message: "AlreadyDelegated" },
    10: { message: "NotDelegated" },
    11: { message: "WrongOperator" },
    12: { message: "WrongCommit" },
    13: { message: "EmptyBundle" },
    14: { message: "TooEarly" },
    15: { message: "BadToken" },
    16: { message: "TooLarge" },
    17: { message: "TooLate" },
    20: { message: "Paused" },
    21: { message: "BadPause" },
    22: { message: "OverLimit" },
    23: { message: "TooMany" },
    30: { message: "Closed" },
    31: { message: "NotClosed" },
    32: { message: "WrongNumber" },
    33: { message: "NotCounted" },
    34: { message: "Overdrawn" },
    35: { message: "Unbalanced" },
    /**
     * The app's `flyby_check` did not allow a commit.
     */
    40: { message: "Refused" }
};
