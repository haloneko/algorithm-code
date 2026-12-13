import { t, type Locale } from "../../i18n";
import type messages from "../../i18n/diagnostics/en.json";
import type { LspDiagnostic } from "./lsp";

type Key = keyof typeof messages | "problemEditorSyntaxError";
type Rule = readonly [pattern: RegExp, key: Key];

// Match one complete diagnostic line. Capture groups map to {{arg1}}, {{arg2}}, ...
// in src/i18n/diagnostics/*.json. Put specific suggestions before broad matches.
const python: Rule[] = [
  [/^expected an indented block after (?:function|class) definition$/i, "pyDefinition"],
  [/^expected `([^`]+)`, found end of file$/i, "pyEndToken"],
  [/^expected [`']:['`](?:, found newline)?$/i, "pyColon"],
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

// Ruff codes are stable across changes to the wording. Python's built-in checker
// also emits F821 and F823 and uses the same source range for the identifier.
function ruff(language: Locale, code: string, message: string, name: string) {
  switch (code) {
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
    case "F821": return render(language, "pyUndefined", name);
    case "F823": return render(language, "pyLocal", name);
  }
}

export function replaceDiagnosticMessage(
  language: "python" | "cpp", { code, message }: LspDiagnostic, locale: Locale, name = "",
) {
  const rules = language === "python" ? python : cpp;
  // Keep compiler flags, line endings and secondary notes intact.
  return message.replace(/[^\r\n]+/g, (line, offset) => {
    if (language === "python" && offset === 0) {
      const translated = ruff(locale, code, line, name);
      if (translated) return translated;
    }
    const location = language === "cpp" && line.match(/^(.+?:\d+:\d+: )(note|warning|error): /);
    const body = location ? line.slice(location[0].length) : line;
    const suffix = body.match(/(?: \[-[\w=+-]+\]| \(detected at line \d+\)| on line \d+| \(fix(?:es)? available\))$/)?.[0] ?? "";
    const input = body.slice(0, body.length - suffix.length).replace(/[‘’]/g, "'");
    for (const [pattern, key] of rules) {
      const match = pattern.exec(input);
      if (!match) continue;
      let prefix = "";
      if (location) {
        const label = location[2] === "note" ? "cppNote" : location[2] === "error" ? "cppError" : "cppWarning";
        prefix = location[1] + render(locale, label) + ": ";
      }
      const tail = suffix.startsWith(" (fix") ? render(locale, "cppFix") : suffix;
      return prefix + render(locale, key, ...match.slice(1)) + tail;
    }
    return line;
  });
}
