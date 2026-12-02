const lib = 'file:///D:/works/dsh-mc-decompiler/lib/forward/engineering/apisurface.js'
const { extractApi } = await import(lib)

const big = `package demo;

import java.util.List;

public class Everything<T extends Comparable<T>> extends Base<List<String>> implements Tagged, Runnable {
  public static final int[] NUMS = { 1, 2, 3 };
  public final Runnable job = new Runnable() {
    public void run() { touch(); }
  };
  public final java.util.function.Supplier<String> label = () -> { return "x"; };
  private static int seed;
  static {
    seed = compute();
  }
  {
    seed = seed + 1;
  }
  public Everything() {
    init(this);
  }
  public Everything(int seedValue) {
    this.seed = seedValue;
  }
  public void run() {
    synchronized (this) {
      try {
        helper();
      } catch (RuntimeException error) {
        cleanup();
      } finally {
        done();
      }
    }
  }
  public Object make() {
    class Local { public int value() { return 1; } }
    return new Local();
  }
  public int[] grow(int... more) { return NUMS; }
  private static int compute() { return 1; }
  private void init(Everything<T> self) {}
  private void touch() {}
  private void helper() {}
  private void cleanup() {}
  private void done() {}
  public static class Inner {
    public int v;
    public Inner(int v) { this.v = v; }
  }
  public enum Mode {
    FAST(1) { public String label() { return "f"; } },
    SLOW(2) { public String label() { return "s"; } };
    private final int code;
    Mode(int code) { this.code = code; }
    public int code() { return code; }
    public abstract String label();
  }
  public interface Contract {
    int SIZE = 3;
    int size();
    default int twice() { return size() * 2; }
  }
  public @interface Mark {
    int value();
    String name() default "x";
  }
  public record Point(int x, int y) implements Contract {
    public Point {
      if (x < 0) throw new IllegalArgumentException("neg");
    }
    public int size() { return 2; }
    public int x() { return x; }
  }
}

abstract class Base<S> {
  public abstract void base();
}

interface Tagged {
  String tag();
}
`

const types = extractApi([{ relative: 'src/main/java/demo/Everything.java', text: big, language: 'java' }])
for (const t of types) {
  console.log(`${t.name}(${t.kind}) super=[${t.supertypes.join(',')}] members=[${t.members
    .map((m) => (m.kind === 'field' ? `f:${m.visibility[0]}:${m.name}:${m.type}` : `${m.visibility[0]}:${m.name}(${m.params.join(',')}):${m.type}`))
    .join(' ')}]`)
}
console.log('types:', types.length)
