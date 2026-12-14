import { t, type Locale } from "../../i18n";
import type messages from "../../i18n/diagnostics/en.json";
import type { LspDiagnostic } from "./lsp";

type Key = keyof typeof messages | "problemEditorSyntaxError";
type Rule = readonly [pattern: RegExp, key: Key];

// Match one complete diagnostic line. Capture groups map to {{arg1}}, {{arg2}}, ...
// in src/i18n/diagnostics/*.json. Put specific suggestions before broad matches.
const python: Rule[] = [
  [/^invalid syntax\. Maybe you meant '==' or ':=' instead of '='\?$/i, "pyCondition"],
  [/^expected `:`, found `=`$/i, "pyCondition"],
  [/^expected an identifier, but found a keyword `([^`]+)` that cannot be used here$/i, "pyKeyword"],
  [/^expected an assignment target$/i, "pyTarget"],
  [/^leading zeros in decimal integer literals are not permitted; use an 0o prefix for octal integers$/i, "pyLeadingZero"],
  [/^f-string: invalid conversion character(?:[,:].+)?$/i, "pyFormat"],
  [/^f-string: (?:empty expression not allowed|valid expression required before '}'|expecting a valid expression after '{')$/i, "pyEmptyFormat"],
  [/^generator expression must be parenthesized$/i, "pyComprehension"],
  [/^expected `in`, found name$/i, "pyIn"],
  [/^expected an indented block after (?:function|class) definition$/i, "pyDefinition"],
  [/^expected `([^`]+)`, found end of file$/i, "pyEndToken"],
  [/^(?:expected|应为|預期為) [`'"]:['`"](?:, found newline)?$/i, "pyColon"],
  [/^expected an indented block after [`'](.+?)[`'](?: statement| clause| definition)?(?: on line \d+)?$/i, "pyIndentAfter"],
  [/^expected an indented block$/i, "pyIndent"],
  [/^unexpected indent(?:ation)?$/i, "pyIndentExtra"],
  [/^unindent does not match any outer indentation level$/i, "pyIndentMismatch"],
  [/^inconsistent use of tabs and spaces in indentation$/i, "pyTabs"],
  [/^(?:unterminated triple-quoted string literal|missing closing triple quote in string literal)$/i, "pyTriple"],
  [/^(?:unterminated string literal|missing closing quote in string literal|EOL while scanning string literal)$/i, "pyString"],
  [/^unexpected EOF while parsing$/i, "pyEnd"],
  [/^'(.+)' was never closed$/i, "pyUnclosed"],
  [/^unmatched '(.+)'$/i, "pyUnmatched"],
  [/^closing parenthesis '(.+)' does not match opening parenthesis '(.+)'$/i, "pyBracket"],
  [/^expected a parameter or the end of the parameter list$/i, "pyParam"],
  [/^duplicate (?:parameter|argument) ['"](.+?)['"](?: in function definition)?$/i, "pyDuplicate"],
  [/^(?:parameter without a default cannot follow a parameter with a default|non-default argument follows default argument|parameter without a default follows parameter with a default)$/i, "pyDefault"],
  [/^positional argument (?:follows|cannot follow) keyword argument$/i, "pyPositional"],
  [/^invalid (?:annotated |augmented )?assignment target$/i, "pyAssignment"],
  [/^cannot assign to .+? here\. Maybe you meant '==' instead of '='\?$/i, "pyAssignCompare"],
  [/^simple statements must be separated by newlines or semicolons$/i, "pySeparate"],
  [/^expected [`']except[`'] or [`']finally[`'] (?:after `try` block|block)$/i, "pyTry"],
  [/^invalid decimal (?:integer )?literal$/i, "pyDecimal"],
  [/^f-string: expecting [`'](.+?)[`']$/i, "pyFString"],
  [/^invalid syntax\. Perhaps you forgot a comma\?$/i, "pyComma"],
  [/^expected newline, found `(.+?)`$/i, "pyNewline"],
  [/^expected `(.+?)`, found name$/i, "pyFoundName"],
  [/^expected `(.+?)`, found int$/i, "pyFoundInt"],
  [/^expected `(.+?)`, found newline$/i, "pyFoundLine"],
  [/^expected `(.+?)`, found `(.+?)`$/i, "pyFound"],
  [/^expected [`'](.+?)[`']$/i, "diagExpected"],
  [/^expected an expression$/i, "diagExpression"],
  [/^expected a statement$/i, "diagStatement"],
  [/^expected (?:an identifier|a name)$/i, "diagIdentifier"],
  [/^[`'](break|continue)[`'] (?:outside (?:of )?(?:a )?loop|not properly in loop)$/i, "pyLoop"],
  [/^[`']await[`'] (?:statement )?outside (?:of )?(?:an? )?(?:async )?function$/i, "pyAsync"],
  [/^[`'](return|yield|yield from)[`'] (?:statement )?outside (?:of )?(?:a )?function$/i, "pyFunction"],
  [/^default 'except:' must be last$/i, "pyExcept"],
  [/^two starred expressions in assignment$/i, "pyStars"],
  [/^invalid syntax$/i, "problemEditorSyntaxError"],
];

const cpp: Rule[] = [
  [/^for loop has empty body$/i, "cppEmptyFor"],
  [/^while loop has empty body$/i, "cppEmptyWhile"],
  [/^if statement has empty body$/i, "cppEmptyIf"],
  [/^put the semicolon on a separate line to silence this warning$/i, "cppEmptyNote"],
  [/^chained comparison '([^']+)' does not behave the same as a mathematical expression$/i, "cppChain"],
  [/^comparisons like '([^']+)' do not have their mathematical meaning$/i, "cppChain"],
  [/^result of comparison of constant (.+?) with expression of type '([^']+)' is always (true|false)$/i, "cppAlways"],
  [/^comparison of constant '(.+?)' with boolean expression is always (true|false)$/i, "cppBool"],
  [/^self-comparison always evaluates to (true|false)$/i, "cppSelf"],
  [/^member reference type '(.+?)' is a pointer; did you mean to use '->'\?$/i, "cppPointerDot"],
  [/^member reference type '(.+?)' is not a pointer; did you mean to use '\.'\?$/i, "cppObjectArrow"],
  [/^comparison between pointer and integer \('(.+?)' and '(.+?)'\)$/i, "cppPointerInt"],
  [/^array type '(.+?)' is not assignable$/i, "cppArrayAssign"],
  [/^incompatible types in assignment of '.+?' to '([^']+\[\d*\])'$/i, "cppArrayAssign"],
  [/^array initializer must be an initializer list$/i, "cppArrayInit"],
  [/^'(.+?)' declared as an array with a negative size$/i, "cppNegativeSize"],
  [/^size of array '(.+?)' is negative$/i, "cppNegativeSize"],
  [/^variable length arrays (?:in C\+\+ )?are a (?:Clang |C99 )?extension$/i, "cppVariableArray"],
  [/^read of non-const variable '(.+?)' is not allowed in a constant expression$/i, "cppNonConst"],
  [/^declared here$/i, "cppDeclaredHere"],
  [/^invalid range expression of type '(.+?)'; no viable 'begin' function available$/i, "cppRange"],
  [/^remainder by zero is undefined$/i, "cppRemainder"],
  [/^integer overflow in expression$/i, "cppOverflow"],
  [/^overflow in expression; result is (.+?) with type '(.+?)'$/i, "cppOverflowValue"],
  [/^integer literal is too large to be represented in a signed integer type, interpreting as unsigned$/i, "cppUnsigned"],
  [/^implicit conversion from '(.+?)' to '(.+?)' changes value from (.+?) to (.+)$/i, "cppLiteral"],
  [/^implicit conversion of out of range value from '(.+?)' to '(.+?)' is undefined$/i, "cppOutOfRange"],
  [/^(?:(?:left|right) )?shift count is negative$/i, "cppNegativeShift"],
  [/^(?:left|right) shift count >= width of type$/i, "cppShift"],
  [/^shifting a negative signed value is undefined$/i, "cppNegativeValue"],
  [/^multi-character character constant$/i, "cppMultiChar"],
  [/^multiple unsequenced modifications to '(.+?)'$/i, "cppSequence"],
  [/^unsequenced modification and access to '(.+?)'$/i, "cppReadWrite"],
  [/^redefinition of '(.+?)' as different kind of symbol$/i, "cppDifferentKind"],
  [/^previous definition is here$/i, "cppDefinition"],
  [/^(?:array|variable) '(.+?)' declared here$/i, "cppDeclared"],
  [/^variable '(.+?)' declared const here$/i, "cppConstHere"],
  [/^to match this '(.+?)'$/i, "cppMatch"],
  [/^candidate function not viable: requires single argument '(.+?)', but no arguments were provided$/i, "cppSingleNone"],
  [/^candidate function not viable: requires single argument '(.+?)', but (\d+) arguments were provided$/i, "cppSingleMany"],
  [/^candidate function not viable: no known conversion from '(.+?)' to '(.+?)' for (\d+)(?:st|nd|rd|th) argument$/i, "cppCandidate"],
  [/^candidate function not viable: requires (\d+) arguments, but (\d+) (?:was|were) provided$/i, "cppArity"],
  [/^array index (-?\d+) is past the end of the array \(that has type '(.+?)'\)$/i, "cppBoundsType"],
  [/^array index (-?\d+) is before the beginning of the array$/i, "cppNegativeIndex"],
  [/^non-void function '(.+?)' should return a value$/i, "cppReturnNamed"],
  [/^void function '(.+?)' should not return a value$/i, "cppVoidNamed"],
  [/^using the result of an assignment as a condition without parentheses$/i, "cppCondition"],
  [/^excess elements in array initializer$/i, "cppExcess"],
  [/^cannot assign to variable '([^']+)' with const-qualified type '(.+?)'$/i, "cppConstType"],
  [/^(ISO C\+\+\d+) does not allow conversion from string literal to '(.+?)'$/i, "cppWritable"],
  [/^indirection requires pointer operand \('(.+?)' invalid\)$/i, "cppDeref"],
  [/^cannot take the address of an rvalue of type '(.+?)'$/i, "cppAddress"],
  [/^shift count >= width of type$/i, "cppShift"],
  [/^unknown type name '(.+?)'; did you mean '(.+?)'\?$/i, "cppTypeHint"],
  [/^'(.+?)' does not name a type; did you mean '(.+?)'\?$/i, "cppTypeHint"],
  [/^unknown type name '(.+?)'$/i, "cppUnknownType"],
  [/^'(.+?)' does not name a type$/i, "cppUnknownType"],
  [/^use of undeclared identifier '(.+?)'; did you mean '(.+?)'\?$/i, "cppNameHint"],
  [/^'(.+?)' was not declared in this scope; did you mean '(.+?)'\?$/i, "cppNameHint"],
  [/^use of undeclared identifier '(.+?)'$/i, "cppName"],
  [/^'(.+?)' was not declared in this scope$/i, "cppName"],
  [/^expected unqualified-id$/i, "cppId"],
  [/^expected unqualified-id before '(.+?)'(?: token)?$/i, "cppIdBefore"],
  [/^expected ';'(?: at end of declaration| after (?:expression|declaration|class|struct|enum|union|return statement|top level declarator|member declaration|function prototype|do\/while statement))?$/i, "cppSemi"],
  [/^expected '(.+?)' before '(.+?)'(?: token)?$/i, "cppBefore"],
  [/^expected '(.+?)' at end of input$/i, "cppEnd"],
  [/^expected primary-expression before '(.+?)'(?: token)?$/i, "cppExprBefore"],
  [/^expected '([^']+)'$/i, "diagExpected"],
  [/^expected (?:primary-)?expression$/i, "diagExpression"],
  [/^expected statement$/i, "diagStatement"],
  [/^expected identifier$/i, "diagIdentifier"],
  [/^expected (?:a )?type(?: name)?$/i, "cppType"],
  [/^expected (?:a )?declaration$/i, "cppDeclaration"],
  [/^expected parameter declarator$/i, "cppParam"],
  [/^a type specifier is required for all declarations$/i, "cppTypeRequired"],
  [/^'(.+?)' file not found$/i, "cppHeader"],
  [/^(.+?): No such file or directory$/i, "cppHeader"],
  [/^no member named '(.+?)' in '(.+?)'; did you mean '(.+?)'\?$/i, "cppMemberHint"],
  [/^no member named '(.+?)' in '(.+?)'$/i, "cppMember"],
  [/^'(.+?)' is not a member of '(.+?)'$/i, "cppMember"],
  [/^'(.+?)' has no member named '(.+?)'$/i, "cppNoMember"],
  [/^request for member '(.+?)' in '(.+?)', which is of non-class type '(.+?)'$/i, "cppNonClass"],
  [/^member reference base type '(.+?)' is not a structure or union$/i, "cppMemberBase"],
  [/^'(.+?)' is not a namespace(?:-name)?$/i, "cppNotNamespace"],
  [/^no type named '(.+?)' in '(.+?)'$/i, "cppNoType"],
  [/^(?:variable has incomplete type|invalid use of incomplete type) '(.+?)'$/i, "cppIncomplete"],
  [/^redefinition of '(.+?)'$/i, "cppRedefinition"],
  [/^redeclaration of '(.+?)'$/i, "cppRedeclaration"],
  [/^reference to '(.+?)' is ambiguous$/i, "cppAmbiguous"],
  [/^no matching function for call to '(.+?)'$/i, "cppCall"],
  [/^call (?:of overloaded |to )'(.+?)' is ambiguous$/i, "cppAmbiguousCall"],
  [/^called object type '(.+?)' is not a function or function pointer$/i, "cppNotCallable"],
  [/^too few arguments to function '(.+?)'$/i, "cppFew"],
  [/^too many arguments to function '(.+?)'$/i, "cppMany"],
  [/^too (?:few|many) arguments to function call, expected (\d+), (?:have|got) (\d+)$/i, "cppArity"],
  [/^(?:invalid conversion from|no viable conversion from|cannot convert) '(.+?)' to '(.+?)'(?: in (?:initialization|assignment|return))?$/i, "cppConversion"],
  [/^cannot initialize (?:a variable|a parameter|return object) of type '(.+?)' with an (?:lvalue|rvalue|expression) of type '(.+?)'$/i, "cppInit"],
  [/^assigning to '(.+?)' from incompatible type '(.+?)'$/i, "cppAssign"],
  [/^invalid operands to binary expression \('(.+?)' and '(.+?)'\)$/i, "cppOperands"],
  [/^no match for '(.+?)' \(operand types are '(.+?)' and '(.+?)'\)$/i, "cppOperator"],
  [/^(?:expression is not assignable|lvalue required as left operand of assignment)$/i, "cppLvalue"],
  [/^(?:assignment of read-only variable|cannot assign to variable) '(.+?)'(?: with const-qualified type)?$/i, "cppConst"],
  [/^subscripted value is (?:neither array nor pointer|not an array, pointer, or vector)$/i, "cppIndex"],
  [/^array subscript is not an integer$/i, "cppIndexType"],
  [/^array index (-?\d+) is past the end of the array \(that has (\d+) elements?\)$/i, "cppBounds"],
  [/^(?:integer )?division by zero(?: is undefined)?$/i, "cppDivide"],
  [/^(?:'break' statement not in loop or switch statement|break statement not within loop or switch)$/i, "cppBreak"],
  [/^(?:'continue' statement not in loop statement|continue statement not within a loop)$/i, "cppContinue"],
  [/^(?:non-void function does not return a value|no return statement in function returning non-void)$/i, "cppReturn"],
  [/^(?:non-void function does not return a value in all control paths|control reaches end of non-void function)$/i, "cppPaths"],
  [/^(?:void function should not return a value|return-statement with a value, in function returning 'void')$/i, "cppVoid"],
  [/^unused variable '(.+?)'$/i, "cppUnused"],
  [/^(?:variable )?'(.+?)' is used uninitialized(?: when used here| in this function)?$/i, "cppUninitialized"],
  [/^missing terminating (['"]) character$/i, "cppQuote"],
  [/^unterminated (?:\/\* )?comment$/i, "cppComment"],
  [/^'main' must return 'int'$/i, "cppMain"],
];

function render(language: Locale, key: Key, ...args: string[]) {
  const values = Object.fromEntries(args.map((value, i) => [`arg${i + 1}`, value]));
  return t(key, values, language);
}

// Diagnostic codes are stable across changes to the wording. Python's built-in checker
// also emits F821 and F823 and uses the same source range for the identifier.
function pythonRule(language: Locale, code: string, message: string, name: string) {
  switch (code) {
    case "reportCallIssue": {
      const missing = message.match(/^(?:参数|參數) (".+") (?:缺少参数|遺漏引數|的引數遺失)$/)
        ?? message.match(/^Arguments? missing for parameters? (".+")$/);
      if (missing) return render(language, "pyMissingArguments", missing[1]);
      break;
    }
    case "F621": return render(language, "pyStarCount");
    case "F622": return render(language, "pyStars");
    case "F631": return render(language, "pyAssert");
    case "F632": {
      const op = message.match(/\bUse [`'](==|!=)[`']/i);
      return op ? render(language, "pyCompare", op[1]) : render(language, "pyIdentity");
    }
    case "F634": return render(language, "pyTuple");
    case "F701": return render(language, "pyLoop", "break");
    case "F702": return render(language, "pyLoop", "continue");
    case "F704": return /\bawait\b/.test(message) ? render(language, "pyAsync")
      : render(language, "pyFunction", message.includes("yield from") ? "yield from" : "yield");
    case "F706": return render(language, "pyFunction", "return");
    case "F707": return render(language, "pyExcept");
    case "reportUndefinedVariable":
    case "F821": return render(language, "pyUndefined", name);
    case "reportUnboundVariable":
    case "F823": return render(language, "pyLocal", name);
  }
}

// Only inspect characters flagged by the checker. Chinese text in comments,
// strings and valid identifiers must not generate diagnostics of its own.
const punctuation: Record<string, string> = {
  "。": ".", "、": ",", "【": "[", "】": "]", "《": "<", "》": ">",
  "“": '"', "”": '"', "‘": "'", "’": "'", "−": "-", "×": "*", "÷": "/",
  "≤": "<=", "≥": ">=", "≠": "!=",
};

function characterHint(locale: Locale, input: string, sourceText: string) {
  const point = input.match(/^character <U\+([\da-f]{4,6})> not allowed in an identifier$/i)
    ?? input.match(/^unexpected character <U\+([\da-f]{4,6})>$/i)
    ?? input.match(/^invalid character '.+' \(U\+([\da-f]{4,6})\)$/i)
    ?? input.match(/^invalid non-printable character U\+([\da-f]{4,6})$/i);
  let symbol = input.match(/^Got unexpected token (.)$/u)?.[1];
  if (point) {
    const value = parseInt(point[1], 16);
    if (value > 0x10ffff) return;
    symbol = String.fromCodePoint(value);
  }
  // Older GCC versions report the first UTF-8 byte as an octal escape.
  if (/^stray '\\[0-7]{3}' in program$/.test(input)) symbol = sourceText;
  if (input === "Treating Unicode character as whitespace") {
    return render(locale, sourceText === "\u3000" ? "diagSpace" : "diagUnicodeSpace");
  }
  if (!symbol) return;
  if (symbol === "\u3000") return render(locale, "diagSpace");
  const ascii = /^[！-／：-＠［-｀｛-～]$/u.test(symbol) ? symbol.normalize("NFKC") : punctuation[symbol];
  if (ascii) return render(locale, "diagPunctuation", symbol, ascii);
  if (point) return render(locale, "diagInvalidChar", symbol, "U+" + symbol.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"));
}

export function replaceDiagnosticMessage(
  language: "python" | "cpp", { code, message }: LspDiagnostic, locale: Locale, sourceText = "",
) {
  const rules = language === "python" ? python : cpp;
  if (language === "python" && code === "reportAttributeAccessIssue") {
    const unknown = /^Cannot access attribute "([^"]+)" for class "([^"]+)"\r?\n\s*Attribute "[^"]+" is unknown$/.exec(message);
    if (unknown) return render(locale, "pyMissingAttribute", unknown[2], unknown[1]);
  }
  // Keep compiler flags, line endings and secondary notes intact.
  return message.replace(/[^\r\n]+/g, (line, offset) => {
    if (language === "python" && offset === 0) {
      const translated = pythonRule(locale, code, line, sourceText);
      if (translated) return translated;
    }
    const location = language === "cpp" && line.match(/^(.+?:\d+:\d+: )(note|warning|error): /);
    const body = location ? line.slice(location[0].length) : line;
    const suffix = body.match(/(?: \[-[\w=+-]+\]| \(detected at line \d+\)| on line \d+| \(fix(?:es)? available\))$/)?.[0] ?? "";
    const text = body.slice(0, body.length - suffix.length);
    let translated = characterHint(locale, text, sourceText);
    if (!translated) {
      const input = text.replace(/[‘’]/g, "'");
      for (const [pattern, key] of rules) {
        const match = pattern.exec(input);
        if (match) {
          translated = render(locale, key, ...match.slice(1));
          break;
        }
      }
    }
    if (!translated) return line;
    const tail = suffix.startsWith(" (fix") ? render(locale, "cppFix") : suffix;
    if (!location) return translated + tail;
    const label = location[2] === "note" ? "cppNote" : location[2] === "error" ? "cppError" : "cppWarning";
    return location[1] + render(locale, label) + ": " + translated + tail;
  });
}
