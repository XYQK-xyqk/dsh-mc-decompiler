import { extractApi } from 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'

function show(language, relative, label, text) {
  const types = extractApi([{ relative, language, text }])
  const described = types.map(
    (type) => `${type.name}[${type.kind}: ${type.members.map((member) => member.name).join(' ')}]`,
  )
  console.log(`${label.padEnd(38)} ${JSON.stringify(described)}`)
}
const java = (label, text) => show('java', 'src/main/java/demo/E.java', label, text)
const kotlin = (label, text) => show('kotlin', 'src/main/kotlin/demo/E.kt', label, text)

java('constants then fields and methods', 'enum E { A, B; private final int x = 1; public int getX() { return x; } }')
java('no constants', 'enum E { ; public void f() {} }')
java('no semicolon, no members', 'enum E { A, B }')
java('anonymous class argument', 'enum E { A(new Runnable() { public void run() { } }), B; public void f() {} }')
java('diamond argument', 'enum E { A(new java.util.ArrayList<>()), B; public void f() {} }')
java('arrow argument', 'enum E { A(x -> x + 1), B; public void f() {} }')
java('two comparisons in one arg', 'enum E { A(Math.max(1 < 2 ? 1 : 2, 3 > 4 ? 5 : 6)), B; public void f() {} }')
java('static block after constants', 'enum E { A, B; static { } public void f() {} }')
java('constant body with semicolon in string', 'enum E { A { String s() { return ";"; } }, B; }')
java('nested enum', 'class Outer { enum E { A, B; public void f() {} } }')
java('trailing comma', 'enum E { A, B,; public void f() {} }')
java('real world', `
public enum Status {
    OK(200, "OK"),
    NOT_FOUND(404, "Not Found"),
    SERVER_ERROR(500, "Error") {
        @Override
        public boolean isRetryable() {
            return true;
        }
    };

    private final int code;
    private final String label;

    Status(int code, String label) {
        this.code = code;
        this.label = label;
    }

    public int getCode() {
        return code;
    }

    public boolean isRetryable() {
        return false;
    }
}`)

kotlin('constants then a method', 'enum class E {\n  A, B;\n  fun f() {}\n}')
kotlin('constant with a multi-line body', 'enum class E {\n  A {\n    fun g() {}\n  },\n  B;\n  fun f() {}\n}')
kotlin('constructor parameters', 'enum class E(val v: Int) {\n  A(1), B(2);\n  fun f() {}\n}')
kotlin('no members', 'enum class E {\n  A, B\n}')
kotlin('nested in a class', 'class Outer {\n  enum class E {\n    A;\n    fun f() {}\n  }\n}')
kotlin('comparison in arguments', 'enum class E {\n  A(if (1 < 2) 1 else 2), B;\n  fun f() {}\n}')
kotlin('real world', `
enum class Mode(val wire: String) {
    FAST("fast"),
    SAFE("safe") {
        override fun toString(): String = "safe-mode"
    };

    fun same(other: Mode): Boolean = this == other
}`)